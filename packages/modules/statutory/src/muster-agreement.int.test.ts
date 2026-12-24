import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  approveRun,
  createRun,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  requestHold,
  runComputeSweep,
  sendForVerification,
  verifyRun,
} from '@solarhr/module-payroll-run';
import { saveCycleSettings } from '@solarhr/module-period-close';
import { musterData } from './muster-data';
import { musterLayoutSchema, MUSTER_FORMAT } from './pure/muster';
import { registerData } from './register-data';
import {
  as,
  closeAttendancePeriod,
  decide,
  pinClocks,
  runOutputsSweep,
  seedStatutoryForTest,
  startStory,
  type Story,
} from './testing';

/*
 * The two musters of a calendar-month cycle say the same paid days: the statutory one, made from the
 * locked run, and the company's own, made from period close. September 2026, with a day of loss of
 * pay; the clocks are pinned to 5 October.
 */

const gate = await databaseTestGate();
const CLOCK = new Date('2026-10-05T04:30:00Z');

const status = {
  live: 'Live',
  resigned: 'Resigned',
  contract_end: 'Contract End',
  left: 'Left',
  not_joined: 'Not Joined',
};
const LAYOUT = musterLayoutSchema.parse({
  format: MUSTER_FORMAT,
  titleLines: ['Monthly muster'],
  documentNumber: 'DEMO-HR-ATT-02',
  revisionNumber: '01',
  parameters: [],
  dateFormat: 'DD-MMM-YY',
  dayHeading: 'D',
  monthFormat: 'MMM-YY',
  payrollDays: { basis: 'cycle' },
  legend: { heading: 'Codes', codes: [] },
  statusWords: status,
  provisionalText: 'Not closed',
  columns: [
    { source: 'employee_code', heading: 'Emp Id' },
    { source: 'payable', heading: 'Total Days Payable' },
  ],
});

describe.skipIf(!gate.available)('statutory and company muster paid days (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  let periodId: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedStatutoryForTest(t);
    st = await startStory(t, { prefix: 'WPM', clock: CLOCK });
    const { team } = st;
    await as(st, team.hr, (s) =>
      saveCycleSettings(s, {
        legalEntityId: team.fx.entityId,
        effectiveFrom: '2026-09-01',
        startDay: 1,
        cutOffDays: 2,
        reminderDays: [],
      }),
    );
    periodId = await closeAttendancePeriod(t, team, {
      from: '2026-09-01',
      to: '2026-09-30',
      absences: [{ person: 'asha', date: '2026-09-15' }],
      now: CLOCK,
    });
    const run = await as(st, st.preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    // Dev has no bank account: the pay is held, the days are worked out all the same.
    const hold = await as(st, st.preparer, (s) =>
      requestHold(s, {
        runId: run.id,
        personId: team.fx.persons.dev,
        reason: 'Bank account awaited from the employee.',
      }),
    );
    await decide(st, st.approver, 'payroll.hold', hold.id);
    await as(st, st.preparer, (s) => queueCompute(s, { runId: run.id }, { now: CLOCK }));
    expect((await runComputeSweep(t.client.db, { now: CLOCK })).failed).toBe(0);
    await as(st, st.preparer, (s) => sendForVerification(s, { runId: run.id }));
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId: run.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(st, st.verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(st, st.approver, (s) => approveRun(s, { runId: run.id }));
    await as(st, st.preparer, (s) => lockRun(s, { runId: run.id }));
    await runOutputsSweep(t.client.db, { deps: { store: store.store } });
  }, 900_000);
  afterAll(async () => {
    pinClocks(null);
    await store?.cleanup();
    await t?.drop();
  });

  it('gives each person the same paid days in both, loss of pay taken', async () => {
    const entity = st.team.fx.entityId;
    const statutory = await as(st, st.preparer, (s) =>
      registerData(s, { legalEntityId: entity, month: '2026-09-01', kind: 'attendance' }),
    );
    const company = await as(st, st.team.hr, (s) =>
      musterData(
        s,
        {
          legalEntityId: entity,
          entityName: 'Demo',
          periodId,
          layout: LAYOUT,
          visible: new Set(Object.values(st.team.fx.persons)),
        },
        { now: CLOCK },
      ),
    );
    const paid = new Map(company.data.people.map((p) => [p.employeeCode, p.payableDays]));
    expect(statutory.rows.length).toBeGreaterThan(0);
    for (const row of statutory.rows)
      expect(row['payable'], String(row['name'])).toBe(paid.get(String(row['employee_code'])));
    const asha = statutory.rows.find((r) => r['name'] === st.team.fx.names.asha)!;
    expect(asha['payable']).toBe(29);
  });
});
