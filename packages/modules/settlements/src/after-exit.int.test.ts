import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, isNull, like, sql } from '@solarhr/db/orm';
import {
  auditLog,
  bonusRunPeople,
  bonusRuns,
  payrollPayslips,
  payrollAdjustments,
  payrollRunPeople,
  payrollRuns,
  rolePermissions,
  roles,
} from '@solarhr/db';
import { createDb } from '@solarhr/db';
import type { Actor } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  addFormerEmployees,
  addOneOffPeople,
  approveRun,
  registerFormerPaymentCheck,
  cancelRun,
  createRun,
  formerEmployeeOptions,
  getPersonSheet,
  getVariance,
  listAdjustmentTypes,
  listRunPeople,
  markReviewed,
  queueCompute,
  requestAdjustment,
  runChecks,
  runCompute,
  runPeopleLocked,
  sendForVerification,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  generateBankFiles,
  getJournal,
  listLayouts,
  loadRegisterPeople,
  myPayslips,
  openPayslip,
} from '@solarhr/module-payroll-outputs';
import { startClaimsStory, type Kit } from './claims-kit';
import {
  approveBonusRun,
  cancelSettlement,
  getBonusRun,
  recomputeSettlement,
  reopenSettlement,
} from './index';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import {
  addDebitAccount,
  addEmployeeLogin,
  as,
  decide,
  pinAllClocks,
  runOutputsSweep,
} from './testing';

/*
 * WP-39, payments to former employees, on the claims kit's invented story (September and October
 * 2026 paid, the 2026 bonus run approved and paid in January 2027). Dev's employment ends on
 * 15 December 2026 (never settled through the system), so he has no employment in January: the
 * January regular run cannot pay his bonus. HR is pointed at a supplementary run of the pay group
 * that last paid him (October's); payroll adds him there as a former employee; the run goes through
 * its stages by different people; the bonus row is paid by it and the bonus run reaches `paid`.
 * Also: the refusals, both viewers of "Not yet paid", nobody approves their own payment, a row the
 * run cannot compute takes no claim, cancelling gives the claim back, two runs computed at the same
 * moment never both take the row, a settlement that paid the bonus still wins, a later rehire does
 * not make him a member, and audit rows carry no amounts. Every date is on or before the story's
 * day, 28 January 2027 (the clock all services read).
 */

const gate = await databaseTestGate();
/*
 * Explicit limit per test (180 s, as the other database files of this module); the story itself is
 * built in beforeAll (900 s). Every race statement below sets lock and statement timeouts, so a hang
 * fails naming the statement rather than as a silent timeout.
 */
const LIMIT_MS = 180_000;
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    const e = error as { code?: string; message: string };
    return `${e.code ?? ''} ${e.message}`;
  }
};

describe.skipIf(!gate.available)('payments after exit (database)', { timeout: LIMIT_MS }, () => {
  let k: Kit;
  let store: TestObjectStore;
  let jan = '';
  let devLogin: Actor;
  /** May read bonus runs and nothing else (no payroll runs, no settlements). */
  let bonusReader: Actor;
  /** Another legal entity of the organisation (its id and code). */
  let other: { id: string; code: string };
  const runs: string[] = [];
  const db = () => k.t.client.db;
  const pool = () => k.t.client.pool;
  const dev = () => k.person('dev');
  const unpaidOfDev = async () =>
    (await as(k.st, k.st.preparer, (s) => getBonusRun(s, { runId: k.bonusRunId }))).unpaid.find(
      (u) => u.personId === dev(),
    );
  const supplementary = async (label: string) => {
    const run = await as(k.st, k.st.preparer, (s) =>
      createRun(s, {
        payGroupId: k.st.team.payGroupId,
        kind: 'supplementary',
        month: '2027-01',
        label,
        // On the story's day (28 January 2027): a payment is never recorded after today.
        payDate: '2027-01-28',
      }),
    );
    runs.push(run.id);
    return run.id;
  };
  const rowOf = async (runId: string) =>
    (
      await db()
        .select()
        .from(payrollRunPeople)
        .where(and(eq(payrollRunPeople.runId, runId), eq(payrollRunPeople.personId, dev())))
    )[0];
  const devBonus = async () =>
    (
      await db()
        .select()
        .from(bonusRunPeople)
        .where(and(eq(bonusRunPeople.runId, k.bonusRunId), eq(bonusRunPeople.personId, dev())))
    )[0]!;

  beforeAll(async () => {
    k = await startClaimsStory('AEX');
    store = await createTestObjectStore();
    await as(k.st, k.st.approver, (s) => approveBonusRun(s, { runId: k.bonusRunId }));
    // Dev left on 15 December 2026 (invented), never settled through the system.
    await pool().query(
      `update employments set end_date = '2026-12-15', end_reason = 'resignation' where person_id = $1 and continued_by_employment_id is null`,
      [dev()],
    );
    // He keeps a sign-in of his own as a former employee, to open his payment advice. The role is
    // offboarding's (`former_employee`, made by its seed, which this module's tests do not run;
    // offboarding depends on settlements, not the other way): here it holds only the one grant the
    // advice needs, `payroll.payslip.own` (offboarding's own test shows the real role carries it).
    const formerRole = k.t.id('role:former_employee');
    await db()
      .insert(roles)
      .values({ id: formerRole, orgId: k.t.orgId, key: 'former_employee', name: 'Former employee' })
      .onConflictDoNothing();
    await db()
      .insert(rolePermissions)
      .values({ orgId: k.t.orgId, roleId: formerRole, permission: 'payroll.payslip.own' })
      .onConflictDoNothing();
    devLogin = await addEmployeeLogin(k.t, {
      name: k.st.team.fx.names.dev,
      personId: dev(),
      roleKey: 'former_employee',
    });
    expect(devLogin.grants.map((g) => g.permission)).toEqual(['payroll.payslip.own']);
    // A reader of bonus runs only (an invented role for the test).
    await db()
      .insert(roles)
      .values({
        id: k.t.id('role:bonus_reader'),
        orgId: k.t.orgId,
        key: 'bonus_reader',
        name: 'Bonus reader',
      })
      .onConflictDoNothing();
    await db()
      .insert(rolePermissions)
      .values({
        orgId: k.t.orgId,
        roleId: k.t.id('role:bonus_reader'),
        permission: 'settlements.bonus.read',
      })
      .onConflictDoNothing();
    bonusReader = await (
      await createCompStaff(k.t, { name: 'Bina Bonusreader Demo-Aex', roleKey: 'bonus_reader' })
    ).actor();
    const others = await pool().query<{ id: string; code: string }>(
      `select id, code from legal_entities where org_id = $1 and id <> $2 order by code limit 1`,
      [k.t.orgId, k.st.team.fx.entityId],
    );
    other = others.rows[0]!;
    k.setClock('2027-01-28');
    await k.closeMonth('2026-12-26', '2027-01-25');
    jan = await k.regularRun('2027-01');
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await k?.t.drop();
  });

  it('points HR at a supplementary run once the pay month is locked, never a dead end', async () => {
    expect(await unpaidOfDev()).toMatchObject({ action: null, cannot: 'after_exit_month_open' });
    // January's regular run pays everyone still employed (their bonus with it), not Dev.
    await k.approveThrough(jan);
    await k.lock(jan);
    await k.pay(jan, '2027-01-28', 'AEX-JAN');
    const janPeople = await as(k.st, k.st.preparer, (s) => listRunPeople(s, { runId: jan }));
    expect(janPeople.map((p) => p.personId)).not.toContain(dev());
    const [bonusRun] = await db().select().from(bonusRuns).where(eq(bonusRuns.id, k.bonusRunId));
    expect(bonusRun!.status).toBe('approved');
    expect(await unpaidOfDev()).toMatchObject({
      claim: null,
      action: 'after_exit_start_run',
      cannot: null,
      payGroupId: k.st.team.payGroupId,
      runId: null,
    });
    // Someone who may read the bonus run but not prepare payroll gets the reason, no ids, no link.
    const hrView = await as(k.st, k.st.approver, (s) => getBonusRun(s, { runId: k.bonusRunId }));
    expect(hrView.unpaid.find((u) => u.personId === dev())).toMatchObject({
      action: null,
      cannot: 'after_exit_for_payroll',
      payGroupId: null,
      runId: null,
    });
  });

  it('someone who has died is never paid after exit through payroll; the reason only for who may see it', async () => {
    // A paid final settlement for a death (invented, put in for the test with the triggers set
    // aside): paid, so it takes no bonus, and the row would otherwise fall to payroll after exit.
    const putDeath = async () => {
      const client = await pool().connect();
      try {
        await client.query('begin');
        // The settlement guard lets a settlement start only as a draft: set aside for test data.
        await client.query(`set local session_replication_role = replica`);
        const made = await client.query<{ id: string }>(
          `insert into settlements (org_id, person_id, employment_id, legal_entity_id, reason, last_working_day, status, opened_by)
             select org_id, person_id, id, $2, 'death', end_date, 'paid', $3 from employments
              where person_id = $1 and end_date = '2026-12-15'
           returning id`,
          [dev(), k.st.team.fx.entityId, k.st.preparer.userId],
        );
        await client.query('commit');
        return made.rows[0]!.id;
      } finally {
        client.release();
      }
    };
    const takeDeath = async (id: string) => {
      const client = await pool().connect();
      try {
        await client.query('begin');
        await client.query(`set local session_replication_role = replica`);
        await client.query(`delete from settlements where id = $1`, [id]);
        await client.query('commit');
      } finally {
        client.release();
      }
    };
    let death = await putDeath();
    try {
      // Payroll (who may read settlements) is told why; a reader of bonus runs only gets neutral words.
      expect(await unpaidOfDev()).toMatchObject({
        action: null,
        cannot: 'after_exit_died',
        payGroupId: null,
        runId: null,
      });
      const neutral = await as(k.st, bonusReader, (s) => getBonusRun(s, { runId: k.bonusRunId }));
      expect(neutral.unpaid.find((u) => u.personId === dev())).toMatchObject({
        action: null,
        cannot: 'after_exit_not_through_payroll',
      });
      // Not offered, and not added by hand either.
      const d = (
        await as(k.st, k.st.preparer, (s) =>
          createRun(s, {
            payGroupId: k.st.team.payGroupId,
            kind: 'supplementary',
            month: '2027-01',
            label: 'Not for the dead',
            payDate: '2027-01-28',
          }),
        )
      ).id;
      expect(await as(k.st, k.st.preparer, (s) => formerEmployeeOptions(s, { runId: d }))).toEqual(
        [],
      );
      expect(
        await refusal(
          as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: d, personIds: [dev()] })),
        ),
      ).toContain('errors.payrollRun.formerNotPayable');
      // Recorded after he was added: the row is not computed and takes no claim.
      await takeDeath(death);
      await as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: d, personIds: [dev()] }));
      death = await putDeath();
      await k.compute(d);
      expect((await rowOf(d))!.issueCodes).toContain('NOT_THROUGH_PAYROLL');
      expect((await devBonus()).claimRunPersonId).toBeNull();
      await as(k.st, k.st.preparer, (s) => cancelRun(s, { runId: d }));
    } finally {
      await takeDeath(death);
    }
    expect(await unpaidOfDev()).toMatchObject({ action: 'after_exit_start_run' });
  });

  it('a death known only from the exit case (its settlement refused or cancelled) is not paid either', async () => {
    // Offboarding registers this check on its exit cases (its own test covers that); settlements
    // cannot import offboarding, so a stand-in answers here as it would for a death case.
    let told = false;
    const stand = () =>
      registerFormerPaymentCheck(
        'offboarding',
        async (_s, people) =>
          new Map(
            people
              .filter((x) => x.personId === dev())
              .map((x) => [x.personId, { reason: 'not_through_payroll' as const, told }]),
          ),
      );
    let off = stand();
    const cancelled = async (on: boolean) => {
      const client = await pool().connect();
      try {
        await client.query('begin');
        await client.query(`set local session_replication_role = replica`);
        if (on)
          await client.query(
            `insert into settlements (org_id, person_id, employment_id, legal_entity_id, reason, last_working_day, status, opened_by)
               select org_id, person_id, id, $2, 'death', end_date, 'cancelled', $3 from employments
                where person_id = $1 and end_date = '2026-12-15'`,
            [dev(), k.st.team.fx.entityId, k.st.preparer.userId],
          );
        else
          await client.query(
            `delete from settlements where person_id = $1 and status = 'cancelled'`,
            [dev()],
          );
        await client.query('commit');
      } finally {
        client.release();
      }
    };
    try {
      for (const settlement of ['refused', 'cancelled'] as const) {
        // Refused: no settlement at all. Cancelled: one for the death, cancelled (it no longer says
        // anything to settlements' own check).
        if (settlement === 'cancelled') await cancelled(true);
        told = false;
        expect(await unpaidOfDev()).toMatchObject({
          action: null,
          cannot: 'after_exit_not_through_payroll',
        });
        told = true;
        expect(await unpaidOfDev()).toMatchObject({ action: null, cannot: 'after_exit_died' });
        const d = (
          await as(k.st, k.st.preparer, (s) =>
            createRun(s, {
              payGroupId: k.st.team.payGroupId,
              kind: 'supplementary',
              month: '2027-01',
              label: `Death case, settlement ${settlement}`,
              payDate: '2027-01-28',
            }),
          )
        ).id;
        expect(
          await as(k.st, k.st.preparer, (s) => formerEmployeeOptions(s, { runId: d })),
        ).toEqual([]);
        expect(
          await refusal(
            as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: d, personIds: [dev()] })),
          ),
        ).toContain('errors.payrollRun.formerNotPayable');
        // Recorded after he was added: blocked at compute, no claim.
        off();
        await as(k.st, k.st.preparer, (s) =>
          addFormerEmployees(s, { runId: d, personIds: [dev()] }),
        );
        off = stand();
        await k.compute(d);
        expect((await rowOf(d))!.issueCodes).toContain('NOT_THROUGH_PAYROLL');
        expect((await devBonus()).claimRunPersonId).toBeNull();
        await as(k.st, k.st.preparer, (s) => cancelRun(s, { runId: d }));
        if (settlement === 'cancelled') await cancelled(false);
      }
    } finally {
      off();
    }
    expect(await unpaidOfDev()).toMatchObject({ action: 'after_exit_start_run' });
  });

  it('a former employee with a final settlement: the bonus is paid once and nothing leaves without its levies (both orders)', async () => {
    const supp = async (label: string) =>
      (
        await as(k.st, k.st.preparer, (s) =>
          createRun(s, {
            payGroupId: k.st.team.payGroupId,
            kind: 'supplementary',
            month: '2027-01',
            label,
            payDate: '2027-01-28',
          }),
        )
      ).id;
    const addDev = (runId: string) =>
      as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId, personIds: [dev()] }));
    const oneOffCodes = async (runId: string) =>
      (await as(k.st, k.st.preparer, (s) => getPersonSheet(s, { runId, personId: dev() }))).sections
        .flatMap((x) => x.lines.map((l) => l.code))
        .filter((c) => c.startsWith('oneoff.src.'));
    const cancel = (runId: string) => as(k.st, k.st.preparer, (s) => cancelRun(s, { runId }));

    // Order 1: the payment after exit first. Its run takes the bonus row.
    const z = await supp('Settlement order 1: payment after exit first');
    await addDev(z);
    await k.compute(z);
    expect((await devBonus()).claimRunPersonId).toBe((await rowOf(z))!.id);
    // A settlement opened for him then (invented, ending on his last day) does not take it from a
    // live run: the run alone carries the bonus, and no settlement item ever reaches it.
    const sid = await k.open('dev', '2026-12-15');
    await as(k.st, k.st.preparer, (s) => recomputeSettlement(s, { id: sid }));
    expect(await devBonus()).toMatchObject({
      claimRunPersonId: (await rowOf(z))!.id,
      claimSettlementId: null,
    });
    await k.compute(z);
    const carried = await oneOffCodes(z);
    expect(carried.some((c) => c.startsWith('oneoff.src.bonus.'))).toBe(true);
    expect(carried.filter((c) => c.startsWith('oneoff.src.settlement.'))).toEqual([]);
    // Approved and unpaid: a run of the month he left pays the settlement, with its levies; the
    // payment after exit stops (computed again it is blocked and cannot be sent), so nothing leaves.
    await k.approveSettlement(sid);
    await k.compute(z);
    expect((await rowOf(z))!.issueCodes).toContain('SETTLEMENT_UNPAID');
    expect(
      await refusal(as(k.st, k.st.preparer, (s) => sendForVerification(s, { runId: z }))),
    ).toContain('errors.payrollRun.blockingChecks');
    expect((await devBonus()).paidRunId).toBeNull();
    await cancel(z);

    // Order 2: the settlement first. While it is approved and unpaid he is not offered, and adding
    // him is refused with the run that pays it named.
    const y = await supp('Settlement order 2: settlement first');
    expect(
      await as(k.st, k.st.preparer, (s) => formerEmployeeOptions(s, { runId: y })),
    ).toMatchObject([{ personId: dev(), blocked: true }]);
    expect(await refusal(addDev(y))).toContain('errors.payrollRun.formerSettlementUnpaid');
    // Where no run can be made for the month he left, the refusal says that instead.
    const lift = registerFormerPaymentCheck(
      'test-no-run',
      async () =>
        new Map([
          [
            dev(),
            {
              reason: 'settlement_unpaid' as const,
              told: true,
              noPayRun: { month: '2026-12', why: 'group_inactive' as const },
            },
          ],
        ]),
    );
    expect(await refusal(addDev(y))).toContain('errors.payrollRun.formerNoPayRun');
    lift();
    // As a draft (reopened, computed again) it takes the bonus row; he may then be added, and his
    // run carries neither the bonus nor any settlement item: nothing to pay there.
    await as(k.st, k.st.preparer, (s) =>
      reopenSettlement(s, { id: sid, reason: 'Reopened for the test (invented).' }),
    );
    await as(k.st, k.st.preparer, (s) => recomputeSettlement(s, { id: sid }));
    expect((await devBonus()).claimSettlementId).toBe(sid);
    await addDev(y);
    await k.compute(y);
    expect((await rowOf(y))!.issueCodes).toContain('AFTER_EXIT_NOTHING_TO_PAY');
    expect((await devBonus()).claimSettlementId).toBe(sid);
    // Approved again: the run after exit is blocked as in order 1.
    await k.approveSettlement(sid);
    await k.compute(y);
    expect((await rowOf(y))!.issueCodes).toContain('SETTLEMENT_UNPAID');
    expect((await devBonus()).paidRunId).toBeNull();

    // Put back: no run, no settlement (reopened, then cancelled); the row is payroll's again.
    await cancel(y);
    await as(k.st, k.st.preparer, (s) =>
      reopenSettlement(s, { id: sid, reason: 'Reopened for the test (invented).' }),
    );
    await as(k.st, k.st.preparer, (s) =>
      cancelSettlement(s, { id: sid, reason: 'Cancelled for the test (invented).' }),
    );
    expect(await devBonus()).toMatchObject({ claimRunPersonId: null, claimSettlementId: null });
    expect(await unpaidOfDev()).toMatchObject({ action: 'after_exit_start_run' });
  });

  it('adds only a former employee of the entity, to a draft supplementary run of the group that last paid him', async () => {
    expect(
      await refusal(
        as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: jan, personIds: [dev()] })),
      ),
    ).toContain('errors.payrollRun.notDraft');
    const a = await supplementary('Bonus after exit');
    expect(await unpaidOfDev()).toMatchObject({ action: 'after_exit_add_to_run', runId: a });
    const hrView = await as(k.st, k.st.approver, (s) => getBonusRun(s, { runId: k.bonusRunId }));
    expect(hrView.unpaid.find((u) => u.personId === dev())).toMatchObject({
      action: null,
      runId: null,
      payGroupId: null,
    });
    const options = await as(k.st, k.st.preparer, (s) => formerEmployeeOptions(s, { runId: a }));
    expect(options).toEqual([expect.objectContaining({ personId: dev(), exitDate: '2026-12-15' })]);
    // Someone who prepares another entity's runs and may read this one sees no names here.
    const elsewhere = await createCompStaff(k.t, {
      name: 'Esha Elsewhere Demo-Aex',
      roleKey: 'payroll',
      scope: { entity: other.code },
    });
    await pool().query(
      `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
         select $1, $2, r.id, 'all', '2024-04-01' from roles r where r.org_id = $1 and r.key = 'hr_executive'`,
      [k.t.orgId, elsewhere.id],
    );
    expect(
      await refusal(
        as(k.st, await elsewhere.actor(), (s) => formerEmployeeOptions(s, { runId: a })),
      ),
    ).toContain('errors.core.notFound');
    // A current employee is no former employee (they are added for one-off payments instead).
    expect(
      await refusal(
        as(k.st, k.st.preparer, (s) =>
          addFormerEmployees(s, { runId: a, personIds: [k.person('asha')] }),
        ),
      ),
    ).toContain('errors.payrollRun.notFormerEmployee');
    // And a former employee is never a one-off member (membership needs an employment).
    await as(k.st, k.st.preparer, (s) => addOneOffPeople(s, { runId: a, personIds: [dev()] }));
    expect(await rowOf(a)).toBeUndefined();
    // Not by someone without the right.
    expect(
      await refusal(
        as(k.st, k.st.team.hr, (s) => addFormerEmployees(s, { runId: a, personIds: [dev()] })),
      ),
    ).toMatch(/AccessDenied|accessDenied/);
    expect(
      await as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: a, personIds: [dev()] })),
    ).toBe(1);
    expect(await rowOf(a)).toMatchObject({ mode: 'one_off', afterExit: true, state: 'included' });
    // In the run but not computed yet: "Not yet paid" says to compute that run, not to add him.
    expect(await unpaidOfDev()).toMatchObject({ action: 'after_exit_compute_run', runId: a });
    expect(
      await refusal(
        as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: a, personIds: [dev()] })),
      ),
    ).toContain('errors.payrollRun.alreadyInRun');
    // The checks say he is paid after leaving; his PAN and bank account are on record.
    await k.compute(a);
    const checks = await as(k.st, k.st.preparer, (s) => runChecks(s, { runId: a }));
    expect(checks.checks.find((c) => c.key === 'after_exit')?.items.map((i) => i.personId)).toEqual(
      [dev()],
    );
    expect(checks.checks.find((c) => c.key === 'after_exit_no_pan')).toBeUndefined();
    expect(checks.checks.find((c) => c.key === 'incomplete_people')).toBeUndefined();
  });

  it('computes one-off items only, in the engine’s after-exit mode, and takes the bonus row', async () => {
    const a = runs[0]!;
    const sheet = await as(k.st, k.st.preparer, (s) =>
      getPersonSheet(s, { runId: a, personId: dev() }),
    );
    expect(sheet.status).toBe('ok');
    expect(sheet.time).toBeNull();
    expect(sheet.attendance).toBeNull();
    expect(sheet.afterExit).toMatchObject({
      exitDate: '2026-12-15',
      panOnRecord: true,
      // The demo pack applies no levy to a payment after exit.
      applied: { pf: false, esi: false, pt: false, lwf: false },
    });
    const codes = sheet.sections.flatMap((x) => x.lines.map((l) => l.code));
    expect(codes.some((c) => c.startsWith('oneoff.src.bonus.'))).toBe(true);
    expect(codes.filter((c) => c.startsWith('earning.'))).toEqual([]);
    expect(codes.filter((c) => /^(pf|esi|pt|lwf)\./.test(c))).toEqual([]);
    const row = await devBonus();
    expect(row.claimRunPersonId).toBe((await rowOf(a))!.id);
    expect(await unpaidOfDev()).toMatchObject({
      claim: { kind: 'run', runId: a, runKind: 'supplementary' },
    });
  });

  it('no PAN on record: the checks warn and the higher tax rule applies', async () => {
    const a = runs[0]!;
    // The one PAN row changed, restored by its id.
    const pan = await pool().query<{ id: string; status: string }>(
      `select id, status from person_identifiers where person_id = $1 and kind = 'pan' and status in ('active', 'pending')`,
      [dev()],
    );
    expect(pan.rows).toHaveLength(1);
    await pool().query(`update person_identifiers set status = 'withdrawn' where id = $1`, [
      pan.rows[0]!.id,
    ]);
    try {
      const checks = await as(k.st, k.st.preparer, (s) => runChecks(s, { runId: a }));
      expect(checks.checks.find((c) => c.key === 'stale')).toBeDefined();
      expect(checks.checks.find((c) => c.key === 'after_exit_no_pan')).toMatchObject({
        severity: 'warning',
        items: [expect.objectContaining({ personId: dev(), detail: 'pan' })],
      });
      await k.compute(a);
      const sheet = await as(k.st, k.st.preparer, (s) =>
        getPersonSheet(s, { runId: a, personId: dev() }),
      );
      expect(sheet.afterExit?.panOnRecord).toBe(false);
      expect(sheet.issues.map((i) => i.code)).toContain('TAX_NO_PAN');
    } finally {
      await pool().query(`update person_identifiers set status = $2 where id = $1`, [
        pan.rows[0]!.id,
        pan.rows[0]!.status,
      ]);
    }
    // No bank account stops the run (it cannot be paid).
    const bank = await pool().query<{ id: string; status: string }>(
      `select id, status from person_bank_accounts where person_id = $1 and status in ('active', 'pending')`,
      [dev()],
    );
    expect(bank.rows).toHaveLength(1);
    await pool().query(`update person_bank_accounts set status = 'withdrawn' where id = $1`, [
      bank.rows[0]!.id,
    ]);
    try {
      const checks = await as(k.st, k.st.preparer, (s) => runChecks(s, { runId: a }));
      expect(checks.checks.find((c) => c.key === 'incomplete_people')).toMatchObject({
        severity: 'blocking',
        items: [expect.objectContaining({ personId: dev(), detail: 'bankAccount' })],
      });
    } finally {
      await pool().query(`update person_bank_accounts set status = $2 where id = $1`, [
        bank.rows[0]!.id,
        bank.rows[0]!.status,
      ]);
    }
    await k.compute(a);
  });

  it('a row the run cannot compute takes no claim; once it can, another run takes the row', async () => {
    // Cancelling A gives its claim back (a cancelled holder is no longer live).
    const a = runs[0]!;
    await as(k.st, k.st.preparer, (s) => cancelRun(s, { runId: a }));
    const b = await supplementary('Bonus after exit (stuck)');
    await as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: b, personIds: [dev()] }));
    // A back-dated rehire (invented) makes him a member of January after he was added as a former
    // employee: B cannot compute his row, and so takes no claim for it.
    const rehire = await pool().query<{ id: string }>(
      `insert into employments (org_id, person_id, position_id, start_date, source)
         select org_id, person_id, position_id, '2027-01-10', 'manual' from employments
          where person_id = $1 and end_date = '2026-12-15' and continued_by_employment_id is null
       returning id`,
      [dev()],
    );
    try {
      await k.compute(b);
      expect((await rowOf(b))!.issueCodes).toContain('EMPLOYED_IN_PERIOD');
      expect((await devBonus()).claimRunPersonId).not.toBe((await rowOf(b))!.id);
    } finally {
      const client = await pool().connect();
      try {
        await client.query('begin');
        await client.query(`set local session_replication_role = replica`);
        await client.query(`delete from employments where id = $1`, [rehire.rows[0]!.id]);
        await client.query('commit');
      } finally {
        client.release();
      }
    }
    // Another run takes the row now.
    const c = await supplementary('Bonus after exit (third)');
    await as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: c, personIds: [dev()] }));
    await k.compute(c);
    expect((await devBonus()).claimRunPersonId).toBe((await rowOf(c))!.id);
    expect((await rowOf(c))!.resultStatus).toBe('ok');
    for (const runId of [b, c]) await as(k.st, k.st.preparer, (s) => cancelRun(s, { runId }));
    runs.splice(0, runs.length);
  });

  it('two runs computed at the same moment never both take the row; the loser is refused clearly', async () => {
    // Two fresh runs, never computed, both with Dev; the row's holder (C) is cancelled, so neither
    // run has a live claim to carry and both must take the row.
    const d = await supplementary('Bonus after exit (D)');
    const e = await supplementary('Bonus after exit (E)');
    for (const runId of [d, e])
      await as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId, personIds: [dev()] }));
    for (const runId of [d, e])
      await as(k.st, k.st.preparer, (s) => queueCompute(s, { runId }, { now: k.now() }));
    await pool().query(
      `update payroll_runs set compute_state = 'running' where id = any($1::uuid[])`,
      [[d, e]],
    );
    // The computes' connections give up on a lock after 10 s (55P03) and on a statement after 20 s
    // (57014), so a hang fails naming the statement.
    const bounded = createDb(
      `${k.t.url}${k.t.url.includes('?') ? '&' : '?'}options=${encodeURIComponent('-c lock_timeout=10s -c statement_timeout=20s')}`,
      { max: 4 },
    );
    // Barrier: hold Dev's bonus row locked, start both computes, wait until both are waiting on a
    // lock (they reach `lockDueRows`), then let them go together. Without that row lock neither
    // would wait and the barrier is never reached. Measured idle: both wait within 2 s.
    const holder = await pool().connect();
    try {
      expect(
        (await bounded.pool.query<{ lock_timeout: string }>('show lock_timeout')).rows[0],
      ).toEqual({ lock_timeout: '10s' });
      expect(
        (await bounded.pool.query<{ statement_timeout: string }>('show statement_timeout')).rows[0],
      ).toEqual({ statement_timeout: '20s' });
      await holder.query('begin');
      await holder.query(`select id from bonus_run_people where id = $1 for update`, [
        (await devBonus()).id,
      ]);
      const computes = [d, e].map((runId) =>
        runCompute(bounded.db, { orgId: k.t.orgId, runId }, { now: k.now() }).then(
          () => null,
          (error: unknown) => String(error),
        ),
      );
      let waiting = 0;
      for (let i = 0; i < 80 && waiting < 2; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        waiting = (
          await pool().query<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
          )
        ).rows[0]!.n;
      }
      await holder.query('commit');
      expect(waiting).toBe(2);
      expect(await Promise.all(computes)).toEqual([null, null]);
    } finally {
      holder.release();
      await bounded.pool.end();
    }
    const claim = (await devBonus()).claimRunPersonId;
    const rows = [(await rowOf(d))!, (await rowOf(e))!];
    expect(rows.filter((r) => r.id === claim)).toHaveLength(1);
    expect(rows.filter((r) => r.resultStatus === 'ok').map((r) => r.id)).toEqual([claim]);
    // The loser carries nothing for Dev: nothing to pay, and its send is refused in words.
    const loser = rows.find((r) => r.id !== claim)!;
    expect(loser.issueCodes).toContain('AFTER_EXIT_NOTHING_TO_PAY');
    expect(
      await refusal(as(k.st, k.st.preparer, (s) => sendForVerification(s, { runId: loser.runId }))),
    ).toContain('errors.payrollRun.blockingChecks');
    await as(k.st, k.st.preparer, (s) => cancelRun(s, { runId: loser.runId }));
    runs.splice(0, runs.length, rows.find((r) => r.id === claim)!.runId);
  });

  it('nobody takes their own payment through any stage, even with a sign-in and the right', async () => {
    const run = runs[0]!;
    await as(k.st, k.st.preparer, (s) => sendForVerification(s, { runId: run }));
    const variance = await as(k.st, k.st.verifier, (s) => getVariance(s, { runId: run }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length)
      await as(k.st, k.st.verifier, (s) => markReviewed(s, { runId: run, personIds: flagged }));
    // For a moment Dev's record names the verifier's sign-in (he could still have one).
    const verifier = k.st.verifier.userId!;
    const before = await pool().query<{ id: string }>(`select id from people where user_id = $1`, [
      verifier,
    ]);
    const devUser = await pool().query<{ user_id: string | null }>(
      `select user_id from people where id = $1`,
      [dev()],
    );
    await pool().query(`update people set user_id = null where user_id = $1`, [verifier]);
    await pool().query(`update people set user_id = $1 where id = $2`, [verifier, dev()]);
    try {
      expect(await refusal(as(k.st, k.st.verifier, (s) => verifyRun(s, { runId: run })))).toContain(
        'errors.payrollRun.stage.ownPayment',
      );
    } finally {
      await pool().query(`update people set user_id = $1 where id = $2`, [
        devUser.rows[0]!.user_id,
        dev(),
      ]);
      for (const p of before.rows)
        await pool().query(`update people set user_id = $1 where id = $2`, [verifier, p.id]);
    }
    // The preparer cannot verify either (the stage rule); the verifier now can, and someone else
    // approves.
    expect(await refusal(as(k.st, k.st.preparer, (s) => verifyRun(s, { runId: run })))).toContain(
      'verifierIsPreparer',
    );
    await as(k.st, k.st.verifier, (s) => verifyRun(s, { runId: run }));
    expect(await refusal(as(k.st, k.st.preparer, (s) => approveRun(s, { runId: run })))).toMatch(
      /approverActedBefore|AccessDenied|accessDenied/,
    );
    await as(k.st, k.st.approver, (s) => approveRun(s, { runId: run }));
  });

  it('is locked and paid by different people; the row and the bonus run are paid', async () => {
    const run = runs[0]!;
    await k.lock(run);
    await k.pay(run, '2027-01-28', 'AEX-SUPP');
    const row = await devBonus();
    expect(row.paidRunId).toBe(run);
    const [bonusRun] = await db().select().from(bonusRuns).where(eq(bonusRuns.id, k.bonusRunId));
    expect(bonusRun!.status).toBe('paid');
    expect(await unpaidOfDev()).toBeUndefined();
    // The bonus register names the run that paid him.
    const view = await as(k.st, k.st.preparer, (s) => getBonusRun(s, { runId: k.bonusRunId }));
    expect(view.register.find((r) => r.personId === dev())).toMatchObject({
      paid: true,
      paidIn: { runId: run, kind: 'supplementary', month: '2027-01-01' },
    });
    // A reader who may not read payroll runs learns the kind and month only.
    const narrow = await as(k.st, bonusReader, (s) => getBonusRun(s, { runId: k.bonusRunId }));
    expect(narrow.register.find((r) => r.personId === dev())?.paidIn).toEqual({
      runId: null,
      kind: 'supplementary',
      month: '2027-01-01',
      label: null,
    });
    const locked = await as(k.st, k.st.preparer, (s) => runPeopleLocked(s, { runId: run }));
    expect(locked.find((p) => p.personId === dev())).toMatchObject({
      afterExit: true,
      exitDate: '2026-12-15',
      paidHere: true,
    });
  });

  it('outputs carry the payment and agree with the run: advice, register, bank file, journal', async () => {
    const run = runs[0]!;
    // A stand-in renderer (as the settlements statement test uses): the slips are drawn and ready.
    const renderer = {
      fontCss: '',
      render: async () => Buffer.from('%PDF-1.4\n% invented payment advice\n%%EOF\n'),
    };
    await runOutputsSweep(db(), { deps: { store: store.store, renderer } });
    const locked = (await as(k.st, k.st.preparer, (s) => runPeopleLocked(s, { runId: run }))).find(
      (p) => p.personId === dev(),
    )!;
    // Register: written only when every total equals the run's to the paisa.
    const register = await as(k.st, k.st.preparer, (s) => loadRegisterPeople(s, run));
    const mine = register.find((p) => p.personId === dev())!;
    expect(mine.totals.net.toString()).toBe(locked.totals.net);
    expect(mine.time).toBeNull();
    // Payment advice in his own payslips (own-payslip permission, no new access path).
    const [slipRow] = await db()
      .select()
      .from(payrollPayslips)
      .where(
        and(
          eq(payrollPayslips.runId, run),
          eq(payrollPayslips.personId, dev()),
          // The slip of the run's own pay (a released hold would have a slip of its own).
          isNull(payrollPayslips.releasedFromRunId),
        ),
      );
    expect(slipRow!.userId).toBe(devLogin.userId);
    const slips = await as(k.st, devLogin, (s) => myPayslips(s, {}));
    expect(slips.map((x) => x.id)).toContain(slipRow!.id);
    const advice = await as(k.st, devLogin, (s) => openPayslip(s, { slipId: slipRow!.id }));
    expect(advice.afterExit).toEqual({ exitDate: '2026-12-15' });
    expect(advice.days).toBeNull();
    // Nobody else's own-payslip right opens it.
    expect(
      await refusal(as(k.st, k.st.employees.asha, (s) => openPayslip(s, { slipId: slipRow!.id }))),
    ).toContain('errors.core.notFound');
    // Bank file: his net, to the paisa.
    const debit = await addDebitAccount(k.st);
    const layout = (await as(k.st, k.st.preparer, (s) => listLayouts(s))).find(
      (l) => l.key === 'demo_delimited',
    )!;
    const files = await as(k.st, k.st.preparer, (s) =>
      generateBankFiles(
        s,
        { runId: run, layoutId: layout.id, debitAccountId: debit, valueDate: '2027-01-28' },
        { store: store.store },
      ),
    );
    expect(files).toMatchObject({ ok: true });
    if (files.ok) {
      expect(files.files.reduce((n, f) => n + f.people, 0)).toBe(1);
      expect(files.files[0]!.total).toBe(locked.payNet);
    }
    // Journal: the bonus, the tax and the net payable are its keys (no ledger is mapped here).
    const journal = await as(k.st, k.st.preparer, (s) => getJournal(s, { runId: run }));
    const keys = journal.unmapped.map((u) => u.key);
    expect(keys).toEqual(expect.arrayContaining(['net_payable']));
    expect(keys.some((x) => x.startsWith('oneoff.src.bonus.'))).toBe(true);
  });

  it('audits who added him and the claim without an amount', async () => {
    const rows = await db()
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.orgId, k.t.orgId),
          sql`(${auditLog.action} = 'payroll.run.former_added' or ${auditLog.action} like 'settlements.bonus_claim.%')`,
        ),
      )
      .orderBy(asc(auditLog.occurredAt));
    expect(rows.some((r) => r.action === 'payroll.run.former_added')).toBe(true);
    expect(rows.some((r) => r.action === 'settlements.bonus_claim.paid')).toBe(true);
    // No figure appears in any of them (only ids, codes and reasons).
    expect(
      JSON.stringify(rows, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toMatch(/"(amount|net|gross|bonus|exGratia)"\s*:/);
  });

  it('a settlement that paid the exit year’s bonus still wins: nothing is offered or paid twice', async () => {
    // The row is already paid; a second row of a later bonus run is not built here. The rule is the
    // same one: a row a settlement paid (`settled_elsewhere`) is never payable, so it is never
    // listed and never carried. Forced on a copy of the state, the triggers set aside for the test.
    const client = await pool().connect();
    try {
      await client.query('begin');
      await client.query(`set local session_replication_role = replica`);
      await client.query(
        `update bonus_run_people set settled_elsewhere = true, paid_run_id = null, claim_run_person_id = null where id = $1`,
        [(await devBonus()).id],
      );
      await client.query(`update bonus_runs set status = 'approved' where id = $1`, [k.bonusRunId]);
      await client.query('commit');
    } finally {
      client.release();
    }
    expect(await unpaidOfDev()).toBeUndefined();
    const c = await supplementary('Nothing left to pay');
    await as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: c, personIds: [dev()] }));
    await k.compute(c);
    expect((await rowOf(c))!.issueCodes).toContain('AFTER_EXIT_NOTHING_TO_PAY');
    expect((await devBonus()).claimRunPersonId).toBeNull();
    await as(k.st, k.st.preparer, (s) => cancelRun(s, { runId: c }));
  });

  it('a later rehire does not make him a member of the month’s runs; he stays a former employee there', async () => {
    // Re-hired from 1 March 2027 in the same seat (invented): January's runs still see him as a
    // former employee of the entity, never as a member.
    await pool().query(
      `insert into employments (org_id, person_id, position_id, start_date, source)
         select org_id, person_id, position_id, '2027-03-01', 'manual' from employments
          where person_id = $1 and end_date = '2026-12-15'`,
      [dev()],
    );
    const d = await supplementary('After the rehire');
    const options = await as(k.st, k.st.preparer, (s) => formerEmployeeOptions(s, { runId: d }));
    expect(options.map((o) => [o.personId, o.exitDate])).toEqual([[dev(), '2026-12-15']]);
    await as(k.st, k.st.preparer, (s) => addOneOffPeople(s, { runId: d, personIds: [dev()] }));
    expect(await rowOf(d)).toBeUndefined();
    await as(k.st, k.st.preparer, (s) => cancelRun(s, { runId: d }));
    const left = await db()
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(and(eq(payrollRuns.kind, 'supplementary'), like(payrollRuns.label, 'After%')));
    expect(left).toHaveLength(1);
  });

  it('a slip opens only through the sign-in linked to its person now (a rehire keeps it; an old login loses it)', async () => {
    const run = runs[0]!;
    const [slip] = await db()
      .select()
      .from(payrollPayslips)
      .where(
        and(
          eq(payrollPayslips.runId, run),
          eq(payrollPayslips.personId, dev()),
          isNull(payrollPayslips.releasedFromRunId),
        ),
      );
    expect(slip!.userId).toBe(devLogin.userId);
    // His record now names a new sign-in (the slip still stores the old one).
    const renewed = await addEmployeeLogin(k.t, {
      name: `${k.st.team.fx.names.dev} (new sign-in)`,
      personId: dev(),
      roleKey: 'former_employee',
    });
    const mine = await as(k.st, renewed, (s) => myPayslips(s, {}));
    expect(mine.find((x) => x.id === slip!.id)?.afterExit).toBe(true);
    expect(
      (await as(k.st, renewed, (s) => openPayslip(s, { slipId: slip!.id }))).afterExit,
    ).toEqual({ exitDate: '2026-12-15' });
    // The old sign-in, stored on the slip but linked to nobody now, opens nothing.
    expect(await as(k.st, devLogin, (s) => myPayslips(s, {}))).toEqual([]);
    expect(
      await refusal(as(k.st, devLogin, (s) => openPayslip(s, { slipId: slip!.id }))),
    ).toContain('errors.core.notFound');
    // Linked to someone else, it sees only that person's slips, never Dev's.
    const bala = k.person('bala');
    const [balaWas] = (
      await pool().query<{ user_id: string | null }>(`select user_id from people where id = $1`, [
        bala,
      ])
    ).rows;
    await pool().query(`update people set user_id = $1 where id = $2`, [devLogin.userId, bala]);
    try {
      const balaSlips = new Set(
        (
          await db()
            .select({ id: payrollPayslips.id })
            .from(payrollPayslips)
            .where(eq(payrollPayslips.personId, bala))
        ).map((r) => r.id),
      );
      const seen = await as(k.st, devLogin, (s) => myPayslips(s, {}));
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((x) => balaSlips.has(x.id))).toBe(true);
      expect(seen.map((x) => x.id)).not.toContain(slip!.id);
      expect(
        await refusal(as(k.st, devLogin, (s) => openPayslip(s, { slipId: slip!.id }))),
      ).toContain('errors.core.notFound');
    } finally {
      await pool().query(`update people set user_id = $1 where id = $2`, [
        balaWas?.user_id ?? null,
        bala,
      ]);
      await pool().query(`update people set user_id = $1 where id = $2`, [devLogin.userId, dev()]);
    }
  });

  // ---- Tax: the year to date of a payment after exit (review of 7171b89) ----

  /** A supplementary run paying Dev an invented spot award after exit, computed. */
  const awardRun = async (label: string, paise: string) => {
    const run = (
      await as(k.st, k.st.preparer, (s) =>
        createRun(s, {
          payGroupId: k.st.team.payGroupId,
          kind: 'supplementary',
          month: '2027-01',
          label,
          payDate: '2027-01-28',
        }),
      )
    ).id;
    await as(k.st, k.st.preparer, (s) => addFormerEmployees(s, { runId: run, personIds: [dev()] }));
    const type = (await as(k.st, k.st.preparer, (s) => listAdjustmentTypes(s))).find(
      (x) => x.key === 'spot_award',
    )!;
    await as(k.st, k.st.preparer, (s) =>
      requestAdjustment(s, {
        runId: run,
        personId: dev(),
        typeId: type.id,
        amount: paise,
        reason: 'Invented award paid after exit (test).',
      }),
    );
    const [adjustment] = await db()
      .select()
      .from(payrollAdjustments)
      .where(eq(payrollAdjustments.runId, run));
    await decide(k.st, k.st.approver, 'payroll.adjustment', adjustment!.id);
    await k.compute(run);
    return run;
  };
  const taxLine = async (runId: string, key: 'tds.annual_tax' | 'tds.this_period') => {
    const sheet = await as(k.st, k.st.preparer, (s) =>
      getPersonSheet(s, { runId, personId: dev() }),
    );
    expect(sheet.status).toBe('ok');
    return BigInt(sheet.tax!.tds.lines.find((l) => l.key === key)!.amount);
  };
  const isStale = async (runId: string) =>
    (await as(k.st, k.st.preparer, (s) => runChecks(s, { runId }))).checks.some(
      (c) => c.key === 'stale',
    );
  // ₹15,00,000 each: tax is due on it whatever the rebate.
  const AWARD = '150000000';

  it('two drafts read the same year to date; once one is locked the other is stale and pays more tax', async () => {
    const p = await awardRun('Award after exit (P)', AWARD);
    const q = await awardRun('Award after exit (Q)', AWARD);
    const before = await taxLine(q, 'tds.this_period');
    expect(await taxLine(p, 'tds.this_period')).toBe(before);
    await k.approveThrough(p);
    await k.lock(p);
    // Q never saw P's payment: it must be computed again before it can go on.
    expect(await isStale(q)).toBe(true);
    await k.approveThrough(q);
    expect(await taxLine(q, 'tds.this_period')).toBeGreaterThan(before);
    await k.lock(q);
  });

  it('two approved runs locked one after the other: the second is refused as stale (the other order)', async () => {
    const r = await awardRun('Award after exit (R)', AWARD);
    const t = await awardRun('Award after exit (S)', AWARD);
    await k.approveThrough(r);
    await k.approveThrough(t);
    await k.lock(t);
    expect(await refusal(k.lock(r))).toContain('errors.payrollRun.stale');
  });

  it('counts only the paying entity’s own pay and tax of the year (decided for payments after exit)', async () => {
    const e = await awardRun('Award after exit (entity)', AWARD);
    const withOctober = await taxLine(e, 'tds.annual_tax');
    // October's regular run, moved to another legal entity of the organisation (test data only,
    // the triggers set aside): it is no longer this employer's pay.
    const [oct] = await db()
      .select({ id: payrollRuns.id, entity: payrollRuns.legalEntityId })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.payGroupId, k.st.team.payGroupId),
          eq(payrollRuns.kind, 'regular'),
          eq(payrollRuns.periodFrom, '2026-10-01'),
        ),
      );
    const move = async (to: string) => {
      const client = await pool().connect();
      try {
        await client.query('begin');
        await client.query(`set local session_replication_role = replica`);
        await client.query(`update payroll_runs set legal_entity_id = $2 where id = $1`, [
          oct!.id,
          to,
        ]);
        await client.query(`update payroll_run_people set legal_entity_id = $2 where run_id = $1`, [
          oct!.id,
          to,
        ]);
        await client.query('commit');
      } finally {
        client.release();
      }
    };
    await move(other.id);
    try {
      expect(await isStale(e)).toBe(true);
      await k.compute(e);
      expect(await taxLine(e, 'tds.annual_tax')).toBeLessThan(withOctober);
    } finally {
      await move(oct!.entity);
    }
    await as(k.st, k.st.preparer, (s) => cancelRun(s, { runId: e }));
  });
});
