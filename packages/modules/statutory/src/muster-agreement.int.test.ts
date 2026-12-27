import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { approvalRequests } from '@solarhr/db';
import { approveRequest } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { DEFAULT_DAY_CODES, saveCodeSet } from '@solarhr/module-attendance';
import { applyForLeave, listLeaveTypes, setLeaveClockOverride } from '@solarhr/module-leave';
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
import { periodsFor, saveCycleSettings } from '@solarhr/module-period-close';
import { addWorkedDay } from '@solarhr/module-period-close/testing';
import { musterData } from './muster-data';
import { buildMuster, musterLayoutSchema, MUSTER_FORMAT, type MusterLayout } from './pure/muster';
import { registerData } from './register-data';
import {
  as,
  at,
  closeAttendancePeriod,
  decide,
  pinClocks,
  runOutputsSweep,
  seedStatutoryForTest,
  startStory,
  type Story,
} from './testing';

/*
 * The two musters of a cycle say the same paid days: the statutory one, made from the locked run,
 * and the company's own, made from period close. A calendar month and a 26th-to-25th cycle, each
 * with a day absent and a day of unpaid leave; the clocks are pinned to 5 October 2026. Then, with
 * the cycle closed, the company's muster takes one code set for the whole of the next one.
 */

const gate = await databaseTestGate();
const CLOCK = new Date('2026-10-05T04:30:00Z');
const AFTER = new Date('2026-10-28T04:30:00Z');

const status = {
  live: 'Working',
  resigned: 'Serving notice',
  contract_end: 'Term ending',
  left: 'Gone',
  not_joined: 'Yet to start',
};
const layout = (columns: unknown[]): MusterLayout =>
  musterLayoutSchema.parse({
    format: MUSTER_FORMAT,
    titleLines: ['Site sheet'],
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
    columns,
  });
const PAID = layout([
  { source: 'employee_code', heading: 'Staff code' },
  { source: 'payable', heading: 'To be paid' },
]);
const total = (code: string) => ({
  source: 'total',
  heading: `${code} total`,
  codes: [{ code, weight: 1 }],
});
const CODED = layout([
  { source: 'employee_code', heading: 'Staff code' },
  { source: 'days', heading: 'Days' },
  total('PR'),
  total('PX'),
]);

const CYCLES = [
  { name: 'a calendar month', startDay: 1, from: '2026-09-01', to: '2026-09-30', paid: 29 },
  { name: 'a 26th-to-25th cycle', startDay: 26, from: '2026-08-26', to: '2026-09-25', paid: 30 },
];

describe.skipIf(!gate.available).each(CYCLES)('the two musters of $name (database)', (cycle) => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  let periodId: string;

  const company = (period: string, definition: MusterLayout, now: Date) =>
    as(st, st.team.hr, (s) =>
      musterData(
        s,
        {
          legalEntityId: st.team.fx.entityId,
          entityName: 'Demo',
          periodId: period,
          layout: definition,
          visible: new Set(Object.values(st.team.fx.persons)),
        },
        { now },
      ),
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedStatutoryForTest(t);
    st = await startStory(t, { prefix: 'WPM', clock: CLOCK });
    const { team } = st;
    // The fixture's cycle starts on the 26th.
    if (cycle.startDay !== 26)
      await as(st, team.hr, (s) =>
        saveCycleSettings(s, {
          legalEntityId: team.fx.entityId,
          effectiveFrom: cycle.from,
          startDay: cycle.startDay,
          cutOffDays: 2,
          reminderDays: [],
        }),
      );

    const early = at('2026-09-01');
    setLeaveClockOverride(() => early);
    const unpaid = (await as(st, team.hr, (s) => listLeaveTypes(s, { asOf: '2026-09-16' }))).find(
      (x) => x.code === 'LOP',
    )!;
    const leave = await as(st, st.employees.bala, (s) =>
      applyForLeave(
        s,
        {
          leaveTypeId: unpaid.id,
          fromDate: '2026-09-16',
          toDate: '2026-09-16',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Family matter at home.',
        },
        { now: early },
      ),
    );
    const [approval] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, leave.id));
    await as(st, team.managers.lead, (s) =>
      approveRequest(s, approval!.id, { comment: null }, { now: early }),
    );
    pinClocks(CLOCK);

    periodId = await closeAttendancePeriod(t, team, {
      from: cycle.from,
      to: cycle.to,
      absences: [
        { person: 'asha', date: '2026-09-15' },
        // No punches on the day of leave.
        { person: 'bala', date: '2026-09-16' },
      ],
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

  it('gives each person the same paid days in both, absence and unpaid leave taken', async () => {
    const statutory = await as(st, st.preparer, (s) =>
      registerData(s, {
        legalEntityId: st.team.fx.entityId,
        month: '2026-09-01',
        kind: 'attendance',
      }),
    );
    const own = await company(periodId, PAID, CLOCK);
    const paid = new Map(own.data.people.map((p) => [p.employeeCode, p.payableDays]));
    expect(statutory.rows.length).toBeGreaterThan(0);
    for (const row of statutory.rows)
      expect(row['payable'], String(row['name'])).toBe(paid.get(String(row['employee_code'])));
    for (const key of ['asha', 'bala'] as const) {
      const row = statutory.rows.find((r) => r['name'] === st.team.fx.names[key])!;
      expect(row['payable'], key).toBe(cycle.paid);
    }
  });

  it('writes a whole cycle in one code set, and takes none dated into a closed one', async () => {
    const save = (effectiveFrom: string, present: string) =>
      as(st, st.team.hr, (s) =>
        saveCodeSet(s, {
          effectiveFrom,
          codes: DEFAULT_DAY_CODES.map((c) =>
            c.situation === 'present' ? { ...c, code: present } : c,
          ),
        }),
      );
    // The first set of a site as much as any later one.
    await expect(save(cycle.to, 'PR')).rejects.toThrow('errors.attendance.codesClosed');

    // Two worked days of the next, open cycle: one before the sets begin, one after.
    for (const date of ['2026-10-05', '2026-10-21'])
      await addWorkedDay(t.client.db, t.orgId, st.team.fx.persons.asha, date);
    const [next] = await as(st, st.team.hr, (s) =>
      periodsFor(s, {
        legalEntityId: st.team.fx.entityId,
        from: '2026-10-05',
        to: '2026-10-05',
      }),
    );
    const sheet = async () => {
      const { data } = await company(next!.id, CODED, AFTER);
      const doc = buildMuster(CODED, data);
      const asha = data.people.find((p) => p.name === st.team.fx.names.asha)!;
      const row = doc.rows.find((r) => r[0] === asha.employeeCode)!;
      const cell = (date: string) => asha.days[data.dates.indexOf(date)];
      return {
        cells: [cell('2026-10-05'), cell('2026-10-21')],
        totals: ['PR total', 'PX total'].map((h) => row[doc.headings.indexOf(h)]),
        legend: doc.legend.map((x) => x.code),
      };
    };

    // A first set that starts inside the cycle covers the whole sheet.
    await save('2026-10-10', 'PR');
    let seen = await sheet();
    expect(seen.cells).toEqual(['PR', 'PR']);
    expect(seen.totals).toEqual([2, 0]);
    expect(seen.legend).toContain('PR');
    expect(seen.legend).not.toContain('P');

    // So does one that changes inside it: the set of the last day.
    await save('2026-10-20', 'PX');
    seen = await sheet();
    expect(seen.cells).toEqual(['PX', 'PX']);
    expect(seen.totals).toEqual([0, 2]);
    expect(seen.legend).toContain('PX');
    expect(seen.legend).not.toContain('PR');
  });
});
