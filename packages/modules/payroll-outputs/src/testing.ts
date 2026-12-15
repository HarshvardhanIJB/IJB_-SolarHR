import { and, desc, eq } from '@solarhr/db/orm';
import { approvalRequests, legalEntityBankAccounts, payrollAdjustments, people } from '@solarhr/db';
import {
  approveRequest,
  getFieldCipher,
  sealSensitive,
  withScope,
  type Actor,
} from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { requestLateLossOfPay, setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { proposeBankAccount, proposeIdentifier } from '@solarhr/module-people';
import {
  addOneOffPeople,
  approveRun,
  createRun,
  listAdjustmentTypes,
  lockRun,
  markReviewed,
  queueCompute,
  releasableHolds,
  requestAdjustment,
  requestHold,
  runComputeSweep,
  selectRelease,
  sendForVerification,
  getVariance,
  verifyRun,
  setPayrollRunClockOverride,
} from '@solarhr/module-payroll-run';
import {
  closeAttendancePeriod,
  addEmployeeLogin,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { registerPayrollOutputsModule } from './register-module';
import { seedPayrollOutputs } from './seed';

registerPayrollOutputsModule();

export * from '@solarhr/module-payroll-run/testing';
export { grantRole } from '@solarhr/module-payroll-run/testing';

/*
 * Test kit: the invented team of the payroll run's own story, taken through August (a joiner, a person
 * with loss of pay, overtime, an approved one-off award and one held person), September (late loss of
 * pay found after August) and a supplementary run that releases the held person. Everything is made
 * through the other modules' services under a prefix of the test's own; every date is fixed and the
 * clocks are pinned, so the tests pass at any hour and on any day. The statutory demo packs cover
 * August to October 2026.
 */

export async function seedPayrollOutputsForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedPayrollRunForTest(t, options);
  return seedPayrollOutputs(t.client.db, t.orgId, options);
}

const TZ = 'Asia/Kolkata';
export const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));

export interface Story {
  t: SeededTestDatabase;
  prefix: string;
  team: PayrollTeam;
  /** Payroll people: the preparer locks, the verifier checks, a second payroll person releases bank files. */
  preparer: Actor;
  verifier: Actor;
  releaser: Actor;
  approver: Actor;
  /** Employees with a login of their own (they open their own payslips). */
  employees: { asha: Actor; bala: Actor; chetan: Actor };
  clock: Date;
  periods: { aug?: string; sep?: string; oct?: string };
  runs: { aug?: string; sep?: string; supp?: string; oct?: string };
  holdId?: string;
  debitAccountId?: string;
}

const db = (st: Story) => st.t.client.db;
export const as = <R>(st: Story, actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(db(st), actor, work);

export function pinClocks(clock: Date | null): void {
  const fn = clock ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
}

export function setClock(st: Story, clock: Date): void {
  st.clock = clock;
  pinClocks(clock);
}

async function decide(st: Story, actor: Actor, entityType: string, entityId: string) {
  const [approval] = await db(st)
    .select()
    .from(approvalRequests)
    .where(
      and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
    )
    .orderBy(desc(approvalRequests.createdAt));
  await as(st, actor, (s) => approveRequest(s, approval!.id, { comment: null }, { now: st.clock }));
}

/** Team, logins and (approved) PAN and bank accounts, except the person named. */
export async function startStory(
  t: SeededTestDatabase,
  options: {
    prefix: string;
    noBank?: ('dev' | 'chetan' | 'asha' | 'bala')[];
    clock?: Date;
    /** Existing logins to act as (browser tests sign these in); otherwise new ones are made. */
    logins?: {
      preparer: Actor;
      verifier: Actor;
      releaser: Actor;
      employees: { asha: Actor; bala: Actor; chetan: Actor };
    };
  },
): Promise<Story> {
  registerLeaveSeams();
  const clock = options.clock ?? at('2026-09-28');
  pinClocks(clock);
  const team = await createPayrollTeam(t, { prefix: options.prefix, joinerStart: '2026-08-10' });
  const staff = async (name: string, roleKey: string) =>
    (await createCompStaff(t, { name, roleKey })).actor();
  const st: Story = {
    t,
    prefix: options.prefix,
    team,
    preparer:
      options.logins?.preparer ?? (await staff(`Prema Preparer ${options.prefix}`, 'payroll')),
    verifier:
      options.logins?.verifier ?? (await staff(`Vikram Verifier ${options.prefix}`, 'payroll')),
    releaser:
      options.logins?.releaser ?? (await staff(`Rekha Releaser ${options.prefix}`, 'payroll')),
    approver: team.reviewer,
    employees: options.logins?.employees ?? {
      asha: await addEmployeeLogin(t, { name: team.fx.names.asha, personId: team.fx.persons.asha }),
      bala: await addEmployeeLogin(t, { name: team.fx.names.bala, personId: team.fx.persons.bala }),
      chetan: await addEmployeeLogin(t, {
        name: team.fx.names.chetan,
        personId: team.fx.persons.chetan,
      }),
    },
    clock,
    periods: {},
    runs: {},
  };
  if (options.logins)
    for (const key of ['asha', 'bala', 'chetan'] as const)
      await db(st)
        .update(people)
        .set({ userId: options.logins.employees[key].userId })
        .where(eq(people.id, team.fx.persons[key]));
  let n = 0;
  const salt = [...options.prefix].reduce((a, c) => a + c.charCodeAt(0), 0);
  for (const key of ['director', 'head', 'lead', 'asha', 'bala', 'chetan', 'dev'] as const) {
    n += 1;
    const personId = team.fx.persons[key];
    const pan = await as(st, team.hr, (s) =>
      proposeIdentifier(s, personId, {
        kind: 'pan',
        value: `ZZZY${String.fromCharCode(65 + (salt % 26))}${String(8000 + n).padStart(4, '0')}Q`,
        effectiveFrom: '2026-01-01',
      }),
    );
    await as(st, st.approver, (s) => approveRequest(s, pan.approvalRequestId));
    if (options.noBank?.includes(key as 'dev') || key === 'dev') continue;
    await addBank(st, key, n, salt);
  }
  return st;
}

export async function addBank(
  st: Story,
  key: 'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev',
  n: number,
  salt: number,
  options: { accountNumber?: string; ifsc?: string } = {},
): Promise<void> {
  const bank = await as(st, st.team.hr, (s) =>
    proposeBankAccount(s, st.team.fx.persons[key], {
      accountHolderName: st.team.fx.names[key],
      bankName: 'Demo Bank',
      ifsc: options.ifsc ?? 'DEMO0000001',
      accountType: 'savings',
      accountNumber:
        options.accountNumber ?? `5000${String(salt).padStart(4, '0')}${String(900000 + n)}`,
      effectiveFrom: '2026-01-01',
    }),
  );
  await as(st, st.approver, (s) => approveRequest(s, bank.approvalRequestId));
}

/** The company's salary account (invented) the bank files debit. */
export async function addDebitAccount(st: Story): Promise<string> {
  const sealed = await sealSensitive(getFieldCipher(), {
    orgId: st.t.orgId,
    kind: 'bank_account',
    purpose: 'legal_entity_bank_accounts.account_number',
    value: `9000${String([...st.prefix].reduce((a, c) => a + c.charCodeAt(0), 0)).padStart(4, '0')}77001`,
  });
  const [row] = await db(st)
    .insert(legalEntityBankAccounts)
    .values({
      orgId: st.t.orgId,
      legalEntityId: st.team.fx.entityId,
      purpose: 'salary',
      bankName: 'Demo Bank',
      ifsc: 'DEMO0000001',
      accountName: `${st.prefix} salary account`,
      accountNumberEnc: sealed.enc,
      accountNumberBidx: sealed.bidx,
      accountNumberLast4: sealed.last4,
      effectiveFrom: '2026-01-01',
    })
    .returning({ id: legalEntityBankAccounts.id });
  st.debitAccountId = row!.id;
  return row!.id;
}

const compute = async (st: Story, runId: string) => {
  await as(st, st.preparer, (s) => queueCompute(s, { runId }, { now: st.clock }));
  const swept = await runComputeSweep(db(st), { now: st.clock });
  if (swept.failed > 0) throw new Error('compute failed');
};

async function spotAwardType(st: Story): Promise<string> {
  return (await as(st, st.preparer, (s) => listAdjustmentTypes(s))).find(
    (x) => x.key === 'spot_award',
  )!.id;
}

async function award(
  st: Story,
  runId: string,
  personKey: 'bala' | 'asha' | 'dev',
  amount: string,
  reason: string,
) {
  await as(st, st.preparer, async (s) =>
    requestAdjustment(s, {
      runId,
      personId: st.team.fx.persons[personKey],
      typeId: await spotAwardType(st),
      amount,
      reason,
    }),
  );
  const [adjustment] = await db(st)
    .select()
    .from(payrollAdjustments)
    .where(eq(payrollAdjustments.runId, runId))
    .orderBy(desc(payrollAdjustments.createdAt));
  await decide(st, st.approver, 'payroll.adjustment', adjustment!.id);
}

/** Checks, approves and locks a computed run through the stages, by different people. */
async function stages(st: Story, runId: string) {
  await as(st, st.preparer, (s) => sendForVerification(s, { runId }));
  const variance = await as(st, st.verifier, (s) => getVariance(s, { runId }));
  const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
  if (flagged.length > 0)
    await as(st, st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
  await as(st, st.verifier, (s) => verifyRun(s, { runId }));
  await as(st, st.approver, (s) => approveRun(s, { runId }));
  await as(st, st.preparer, (s) => lockRun(s, { runId }));
}

/** August 2026: a joiner, loss of pay, overtime, an approved award and a held person; computed, checked, approved and locked. */
export async function lockAugust(
  st: Story,
  options: {
    /** Also hold these people's August pay (Dev's is always held). */
    alsoHold?: ('chetan' | 'asha')[];
  } = {},
): Promise<string> {
  const { team } = st;
  st.periods.aug = await closeAttendancePeriod(st.t, team, {
    from: '2026-07-26',
    to: '2026-08-25',
    absences: [{ person: 'asha', date: '2026-08-12' }],
    overtime: [{ person: 'bala', date: '2026-08-13', out: '19:30' }],
    holidays: ['2026-08-15'],
    now: st.clock,
  });
  const run = await as(st, st.preparer, (s) =>
    createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
  );
  st.runs.aug = run.id;
  await award(st, run.id, 'bala', '500000', 'Spot award for the commissioning.');
  const hold = await as(st, st.preparer, (s) =>
    requestHold(s, {
      runId: run.id,
      personId: team.fx.persons.dev,
      reason: 'Bank account awaited from the employee.',
    }),
  );
  st.holdId = hold.id;
  await decide(st, st.approver, 'payroll.hold', hold.id);
  for (const key of options.alsoHold ?? []) {
    const more = await as(st, st.preparer, (s) =>
      requestHold(s, {
        runId: run.id,
        personId: team.fx.persons[key],
        reason: 'Documents awaited from the employee.',
      }),
    );
    await decide(st, st.approver, 'payroll.hold', more.id);
  }
  await compute(st, run.id);
  await stages(st, run.id);
  return run.id;
}

/**
 * September 2026: late loss of pay found after August, and the held person's bank account arrives.
 * With `releaseHeld` the regular run also pays the pay held in August (on the person's own row while
 * they are still employed, or on a row of its own once they have left).
 */
export async function lockSeptember(
  st: Story,
  options: {
    releaseHeld?: boolean;
    /** Runs after attendance is closed and before the run is opened (a test's own change of facts). */
    beforeRun?: () => Promise<void>;
  } = {},
): Promise<string> {
  const { team } = st;
  setClock(st, at('2026-09-10'));
  const late = await as(st, team.hr, (s) =>
    requestLateLossOfPay(
      s,
      {
        personId: team.fx.persons.bala,
        workDate: '2026-08-18',
        milliDays: 1000,
        reason: 'Absence found after payroll.',
      },
      { now: st.clock },
    ),
  );
  await decide(st, st.approver, 'period_close.adjustment', late.id);
  setClock(st, at('2026-09-28'));
  st.periods.sep = await closeAttendancePeriod(st.t, team, {
    from: '2026-08-26',
    to: '2026-09-25',
    absences: [{ person: 'bala', date: '2026-09-02' }],
    now: st.clock,
  });
  await addBank(
    st,
    'dev',
    7,
    [...st.prefix].reduce((a, c) => a + c.charCodeAt(0), 0),
  );
  await options.beforeRun?.();
  const run = await as(st, st.preparer, (s) =>
    createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-09' }),
  );
  st.runs.sep = run.id;
  if (options.releaseHeld) {
    // Every hold of August is released here.
    const holds = await as(st, st.preparer, (s) =>
      releasableHolds(s, { payGroupId: team.payGroupId }),
    );
    for (const hold of holds)
      await as(st, st.preparer, (s) => selectRelease(s, { runId: run.id, holdId: hold.id }));
  }
  await compute(st, run.id);
  await stages(st, run.id);
  return run.id;
}

/** October 2026: an ordinary month after September (the year to date of later slips). */
export async function lockOctober(st: Story): Promise<string> {
  const { team } = st;
  setClock(st, at('2026-10-28'));
  st.periods.oct = await closeAttendancePeriod(st.t, team, {
    from: '2026-09-26',
    to: '2026-10-25',
    holidays: ['2026-10-02'],
    now: st.clock,
  });
  const run = await as(st, st.preparer, (s) =>
    createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-10' }),
  );
  st.runs.oct = run.id;
  await compute(st, run.id);
  await stages(st, run.id);
  return run.id;
}

/**
 * A supplementary run for August: releases the held person and pays Bala a late award. With
 * `releaseOnOneOff` the held person also has a one-off award in it, added first, so the release is
 * carried by their one-off row instead of a row of its own.
 */
export async function lockSupplementary(
  st: Story,
  options: { releaseOnOneOff?: boolean } = {},
): Promise<string> {
  const { team } = st;
  const holds = await as(st, st.preparer, (s) =>
    releasableHolds(s, { payGroupId: team.payGroupId }),
  );
  const run = await as(st, st.preparer, (s) =>
    createRun(s, {
      payGroupId: team.payGroupId,
      kind: 'supplementary',
      month: '2026-08',
      label: 'Released hold and late award',
      payDate: '2026-09-28',
    }),
  );
  st.runs.supp = run.id;
  if (options.releaseOnOneOff) {
    await as(st, st.preparer, (s) =>
      addOneOffPeople(s, { runId: run.id, personIds: [team.fx.persons.dev] }),
    );
    await award(st, run.id, 'dev', '200000', 'Award for the August handover.');
  }
  await as(st, st.preparer, (s) => selectRelease(s, { runId: run.id, holdId: holds[0]!.id }));
  await as(st, st.preparer, (s) =>
    addOneOffPeople(s, { runId: run.id, personIds: [team.fx.persons.bala] }),
  );
  await award(st, run.id, 'bala', '300000', 'Award approved after August closed.');
  await compute(st, run.id);
  await stages(st, run.id);
  return run.id;
}

export { decide };

export { runOutputsSweep } from './outputs';
