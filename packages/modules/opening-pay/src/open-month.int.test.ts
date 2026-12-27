import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { openingPayRecords } from '@solarhr/db';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  approveRun,
  cancelRun,
  createPayGroup,
  createRun,
  excludePerson,
  getPersonSheet,
  lockRun,
  openRunMonths,
  previewPersonPay,
  queueCompute,
  resetTaxDeclarationSource,
  runChecks,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { recordNoEarlierPay } from './index';
import { seedOpeningPay } from './seed';

/*
 * A company that runs April and May 2026 in the product. While April's run is not locked, April is
 * neither paid nor open to "no earlier pay": May waits for the lock, and then works its tax with
 * April's pay in it. Invented people only.
 */

const gate = await databaseTestGate();
const at = (date: string) => new Date(zonedMs(date, '10:00', 'Asia/Kolkata'));
let clock = at('2026-04-27');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};
const YEAR = { start: '2026-04-01', end: '2027-03-31' };
const REFUSED = 'errors.openingPay.openRun';

type Key = 'director' | 'bala' | 'dev';

describe.skipIf(!gate.available)('a month an open run is still to pay (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let aprRun: string;
  let mayRun: string;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const personId = (key: Key) => team.fx.persons[key];

  const state = (...keys: Key[]) =>
    as(preparer, (s) =>
      recordNoEarlierPay(s, {
        personIds: keys.map(personId),
        reason: 'Nothing was paid at all.',
      }),
    );
  const stated = async (key: Key) =>
    (
      await db()
        .select({ months: openingPayRecords.months })
        .from(openingPayRecords)
        .where(eq(openingPayRecords.personId, personId(key)))
    ).map((r) => r.months);
  const approve = (requestId: string) =>
    as(verifier, (s) => approveRequest(s, requestId, { comment: null }, { now: clock }));
  const compute = async (runId: string) => {
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
  };
  const newRun = async (month: string, payGroupId = team.payGroupId) =>
    (await as(preparer, (s) => createRun(s, { payGroupId, kind: 'regular', month }))).id;
  const missing = async (runId: string): Promise<string[]> =>
    (await as(preparer, (s) => runChecks(s, { runId }))).checks
      .find((c) => c.key === 'opening_pay_missing')
      ?.items.map((i) => i.personName) ?? [];
  /** The director's tax sheet of a run: the year's salary it worked on, and the month's tax. */
  const taxOf = async (runId: string) => {
    const verify: Actor = {
      ...preparer,
      grants: [
        ...preparer.grants,
        {
          permission: 'tax.declaration.verify',
          scopeType: 'all',
          scopeRef: null,
          departmentIds: [],
          roleKey: 'test',
        },
      ],
    };
    const tax = (
      await as(verify, (s) => getPersonSheet(s, { runId, personId: personId('director') }))
    ).tax!;
    const line = tax.regimes
      .find((r) => r.regime === 'new')!
      .lines.find((l) => l.key === 'salary.gross');
    return { year: BigInt(line!.amount ?? '0'), tds: BigInt(tax.tds.amount) };
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedOpeningPay(db(), t.orgId);
    registerLeaveSeams();
    resetTaxDeclarationSource();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'OPM', joinerStart: '2026-04-01' });
    await addTeamKyc(t, team, { prefix: 'OPM' });
    const staff = async (name: string) =>
      (await createCompStaff(t, { name, roleKey: 'payroll' })).actor();
    preparer = await staff('Prema Preparer Demo-Open');
    verifier = await staff('Vikram Verifier Demo-Open');
    await closeAttendancePeriod(t, team, { from: '2026-03-26', to: '2026-04-25', now: clock });
    clock = at('2026-05-27');
    await closeAttendancePeriod(t, team, { from: '2026-04-26', to: '2026-05-25', now: clock });
    // May's run first: a pay group cannot make a month's run while an earlier one is open.
    mayRun = await newRun('2026-05');
    await compute(mayRun);
    clock = at('2026-04-27');
    aprRun = await newRun('2026-04');
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('refuses to state a month an unlocked run is paying, at every stage before the lock', async () => {
    await compute(aprRun);
    await as(preparer, (s) =>
      excludePerson(s, { runId: aprRun, personId: personId('dev'), reason: 'Paid outside.' }),
    );
    await compute(aprRun);
    clock = at('2026-05-05');
    await expect(state('director')).rejects.toThrow(REFUSED);
    await as(preparer, (s) => sendForVerification(s, { runId: aprRun }));
    await expect(state('director')).rejects.toThrow(REFUSED);
    await as(verifier, (s) => verifyRun(s, { runId: aprRun }));
    await expect(state('director')).rejects.toThrow(REFUSED);
    await as(team.reviewer, (s) => approveRun(s, { runId: aprRun }));
    await expect(state('director')).rejects.toThrow(REFUSED);
    expect(await stated('director')).toEqual([]);
  });

  it('holds May until April locks, then works May’s tax with April’s pay in it', async () => {
    clock = at('2026-05-27');
    await compute(mayRun);
    expect(await missing(mayRun)).toContain(team.fx.names.director);
    await expect(state('director')).rejects.toThrow(REFUSED);

    await as(preparer, (s) => lockRun(s, { runId: aprRun }));
    await compute(mayRun);
    expect(await missing(mayRun)).not.toContain(team.fx.names.director);
    const april = await taxOf(aprRun);
    const may = await taxOf(mayRun);
    // April's year was April and eleven like it; May's is April as paid, May and ten more. Without
    // April it would be a month short.
    expect(april.year).toBeGreaterThan(0n);
    expect(may.year).toBe(april.year);
    expect(april.tds).toBeGreaterThan(0n);
    const preview = await as(preparer, (s) =>
      previewPersonPay(s, {
        payGroupId: team.payGroupId,
        month: '2026-05',
        personId: personId('director'),
      }),
    );
    expect(preview.input!.tax.ytdTds).toBe(april.tds);
  });

  it('takes a month a locked run left them out of, and leaves out the one still open', async () => {
    clock = at('2026-06-02');
    // April locked and paid: from then the months are the product's own, for the director.
    await expect(state('director')).rejects.toThrow('errors.openingPay.nothingToState');
    // Dev was left out of April; May's run is still to pay them.
    const made = await state('dev');
    expect(await stated('dev')).toEqual([['2026-04']]);
    await approve(made.approvalRequestId);
  });

  it('refuses at approval too, where a run for the month has been made since', async () => {
    clock = at('2026-07-02');
    // With May's run cancelled, May can be stated; a new run is made before it is approved.
    await as(preparer, (s) => cancelRun(s, { runId: mayRun }));
    const made = await state('dev');
    mayRun = await newRun('2026-05');
    await expect(approve(made.approvalRequestId)).rejects.toThrow(REFUSED);
  });

  it('counts someone who moved mid-month into the new company’s run alone', async () => {
    const paying = async () =>
      (await as(preparer, (s) => openRunMonths(s, [personId('bala')], YEAR))).get(
        `${personId('bala')}:2026-05`,
      );
    // May's run of the old company has them until the move is recorded.
    expect(await paying()).toBe('OPM monthly payroll');
    const { rows } = await db().execute<{ other: string }>(
      sql`select id as other from legal_entities
          where org_id = ${t.orgId}::uuid and id <> ${team.fx.entityId}::uuid limit 1`,
    );
    const other = rows[0]!.other;
    await db().execute(sql`alter table position_versions disable trigger user`);
    const { rows: seats } = await db().execute<{ id: string }>(
      sql`update position_versions set effective_to = '2026-05-14'
          where effective_to is null and position_id in (select position_id from employments
            where person_id = ${personId('bala')}::uuid)
          returning id`,
    );
    await db().execute(
      sql`insert into position_versions
          select (jsonb_populate_record(v, jsonb_build_object('id', gen_random_uuid(),
              'effective_from', '2026-05-15', 'effective_to', null,
              'legal_entity_id', ${other}::uuid))).*
          from position_versions v where v.id = ${seats[0]!.id}::uuid`,
    );
    await db().execute(sql`alter table position_versions enable trigger user`);
    // A run already made keeps them listed. Made again, the old company's May is without them, and
    // May is in nobody's run until the new company has one.
    await as(preparer, (s) => cancelRun(s, { runId: mayRun }));
    mayRun = await newRun('2026-05');
    expect(await paying()).toBeUndefined();
    const group = await as(team.hr, (s) =>
      createPayGroup(s, {
        legalEntityId: other,
        code: 'OPM-OTHER',
        name: 'OPM other company payroll',
        settings: {
          effectiveFrom: '2026-01-01',
          payDate: { kind: 'last_day' },
          attendanceRule: 'period_ending_in_month',
        },
      }),
    );
    await newRun('2026-05', group.id);
    expect(await paying()).toBe('OPM other company payroll');
  });
});
