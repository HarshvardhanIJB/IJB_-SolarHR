import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { leaveLossOfPay, type AbsenceCaseRow } from '@solarhr/db';
import { systemActor, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, reverseLossOfPay, setLeaveClockOverride } from '@solarhr/module-leave';
import { endEmployment } from '@solarhr/module-org';
import { payableDays, setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  createRun,
  getPersonSheet,
  owedOfCases,
  previewPersonPay,
  queueCompute,
  runComputeSweep,
  setPayrollRunClockOverride,
} from './index';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  workingDays,
  type PayrollTeam,
  type TeamKey,
} from './testing';

/*
 * Ordinary exits recorded after the attendance closed, with no absence case. September 2026 (30
 * days) reads the attendance of 26 August to 25 September, closed on the 28th with everyone still
 * employed; then HR records two exits. Invented people, figures worked by hand:
 *  - Asha: basic ₹30,000 a month; last working day 10 September; absent on every working day from the
 *    11th. Ten of 30 days: ₹10,000. (With the closed record's loss of pay taken as it stands: ₹0.)
 *  - Bala: last working day 18 September; absent on the 2nd and from the 21st. 18 days less the 2nd:
 *    17. The loss of pay of the 22nd is given back after the close, which must change nothing.
 *  - Chetan stays: absent on the 21st, 29 of 30 days, as always.
 */

const gate = await databaseTestGate();
const clock = new Date(zonedMs('2026-09-28', '10:00', 'Asia/Kolkata'));
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

const ASHA_LAST = '2026-09-10';
const BALA_LAST = '2026-09-18';

describe.skipIf(!gate.available)('exits recorded after the attendance closed (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let periodId: string;
  let runId: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const person = (key: TeamKey) => team.fx.persons[key];
  const sheet = (key: TeamKey) =>
    as(preparer, (s) => getPersonSheet(s, { runId, personId: person(key) }));
  const basic = (of: Awaited<ReturnType<typeof sheet>>) =>
    of.sections.flatMap((x) => x.lines).find((l) => l.label === 'Basic')?.amount;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'LEX', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'LEX' });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Preparer Demo-Exit', roleKey: 'payroll' })
    ).actor();
    periodId = await closeAttendancePeriod(t, team, {
      from: '2026-08-26',
      to: '2026-09-25',
      absences: [
        ...workingDays('2026-09-11', '2026-09-25').map((date) => ({
          person: 'asha' as const,
          date,
        })),
        { person: 'bala', date: '2026-09-02' },
        ...workingDays('2026-09-21', '2026-09-25').map((date) => ({
          person: 'bala' as const,
          date,
        })),
        { person: 'chetan', date: '2026-09-21' },
      ],
      now: clock,
    });
    const [given] = await t.client.db
      .select({ id: leaveLossOfPay.id })
      .from(leaveLossOfPay)
      .where(
        and(
          eq(leaveLossOfPay.personId, person('bala')),
          eq(leaveLossOfPay.workDate, '2026-09-22'),
          eq(leaveLossOfPay.kind, 'entry'),
        ),
      );
    await as(team.hr, (s) =>
      reverseLossOfPay(s, { entryId: given!.id, reason: 'Recorded in error.' }, { now: clock }),
    );
    for (const [key, endDate] of [
      ['asha', ASHA_LAST],
      ['bala', BALA_LAST],
    ] as const)
      await as(team.hr, (s) =>
        endEmployment(s, team.employments[key], { endDate, reason: 'Recorded late.' }),
      );
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    runId = run.id;
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(t.client.db, { now: clock })).failed).toBe(0);
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('starts from a close record that still counts the days after the last one', async () => {
    const { people } = await as(systemActor(t.orgId), (s) =>
      payableDays(s, { periodId, personIds: [person('asha')] }),
    );
    expect(people[0]).toMatchObject({ employedTo: '2026-09-25', leftInPeriod: false });
    // More loss of pay than the ten days of September she worked.
    expect(people[0]!.milli.lop).toBeGreaterThan(10_000);
  });

  it('pays the ten days worked in September: basic ₹10,000', async () => {
    const asha = await sheet('asha');
    expect(asha.time).toMatchObject({
      employedTo: ASHA_LAST,
      employedDays: '10',
      basisDays: '30',
      lopDays: '0',
      payableDays: '10',
    });
    expect(basic(asha)).toBe('1000000');
    expect(asha.issues.map((i) => i.code)).not.toContain('LOP_EXCEEDS_PAYABLE_DAYS');
  });

  it('gives a final settlement, which reads the same preview, the same days', async () => {
    const preview = await as(systemActor(t.orgId), (s) =>
      previewPersonPay(s, {
        payGroupId: team.payGroupId,
        month: '2026-09',
        personId: person('asha'),
      }),
    );
    expect(preview.input!.employment.exitDate).toBe(ASHA_LAST);
    expect(preview.input!.time.lopDays).toBe('0');
  });

  it('keeps loss of pay of a day before the last one, whatever is given back later', async () => {
    expect((await sheet('bala')).time).toMatchObject({
      employedDays: '18',
      lopDays: '1',
      payableDays: '17',
    });
  });

  it('changes nothing for someone who stays', async () => {
    expect((await sheet('chetan')).time).toMatchObject({
      employedDays: '30',
      lopDays: '1',
      payableDays: '29',
    });
  });

  it('says an absence is owed the days to the last working day, and none after it', async () => {
    // As an absence case would ask of the same person: the record's days from 26 August to 10
    // September, six and ten.
    const asked = {
      id: '00000000-0000-4000-8000-000000000001',
      personId: person('asha'),
      employmentId: team.employments.asha,
      legalEntityId: team.fx.entityId,
      lastAttendedOn: ASHA_LAST,
      closedOn: null,
    } as AbsenceCaseRow;
    expect(await as(systemActor(t.orgId), (s) => owedOfCases(s, [asked]))).toEqual([
      {
        personId: person('asha'),
        caseId: asked.id,
        month: '2026-09-01',
        state: 'not_run',
        days: 16,
        unknown: 0,
        noRun: false,
      },
    ]);
  });
});
