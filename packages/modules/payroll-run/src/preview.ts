import { and, asc, eq, gte, inArray, lte, ne } from '@solarhr/db/orm';
import { payrollPayGroups, payrollRunPeople, payrollRuns } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ScopedSession,
  getFieldCipher,
  systemActor,
} from '@solarhr/core';
import {
  computeEmployee,
  fromJson,
  salaryTaxCalculator,
  type EmployeeInput,
  type EmployeeResult,
  type PeriodInput,
} from '@solarhr/payroll';
import { SEAL } from './constants';
import { require_, unseal } from './context';
import {
  attendancePeriodOf,
  compensationOf,
  keyedHash,
  loadEarlier,
  loadEarlierByIds,
  loadEnv,
  loadMembers,
  loadOneOffs,
  taxFactsOf,
  taxMonthArgs,
  taxMonthFactsOf,
  textToMilli,
  timeFactsOf,
  type DeclarationReader,
  type Member,
  type OneOffs,
  type RowExtras,
  type RunRow,
} from './gather';
import { settingsOn } from './groups';
import { payrollRunPermissions as p } from './permissions';
import { paidReleaseWhere } from './release-check';
import {
  assembleInput,
  fullMonthInput,
  payDateFor,
  payDateRuleOf,
  payPeriodOf,
  priceExtras,
  rebuildHistory,
} from './pure';
import { codesNoLongerOwed } from './sources';

/*
 * Additive reads for later packages (WP-37: final settlement, statutory bonus, gratuity).
 *
 * `previewPersonPay` builds one person's input for a pay month exactly as a regular run of the
 * group would (compensation, attendance snapshot, tax facts, history, approved adjustments of no
 * run, the registered input sources, priced overtime) without storing anything: the input sources
 * are asked inside a savepoint that is always rolled back (a source may write its own links), so
 * the answer is the one the run will get for the same facts. A settlement computes its figures on
 * this input and the payout run must reproduce them before it can lock.
 *
 * `wageHistory` gives, per person and pay month, the wage bases and paid days of the locked runs
 * (bonus wage, gratuity wage, basic + DA): what a bonus run and the gratuity accrual are built on.
 */

export interface PersonPayPreview {
  /** The engine input (null when the person cannot be paid this month: see `problems`). */
  input: EmployeeInput | null;
  problems: string[];
  member: Member | null;
  period: { from: string; to: string; payDate: string };
  attendance: { periodId: string | null; closed: boolean; inSnapshot: boolean };
  /** What the registered sources gave (labels and amounts), skipped sources left out. */
  sources: RowExtras['sources'];
  /** Keyed hash of everything the input was built from (no amounts): equal hash, equal input. */
  signature: string;
  policyVersionIds: string[];
  /**
   * The caller may not read this person's tax declaration: the pay is worked on the default regime
   * with nothing declared, so its tax may differ from the run's.
   */
  declarationWithheld?: true;
}

class PreviewRollback extends Error {}

/**
 * Needs `payroll.result.read` (it decrypts pay). The caller checks its own permission and scope for
 * the person first. `skipSources` leaves out the caller's own source keys (it adds its items itself).
 */
export async function previewPersonPay(
  s: ScopedSession,
  input: {
    payGroupId: string;
    month: string;
    personId: string;
    skipSources?: string[];
    /** Replaces the registered declaration source (the tax of a draft declaration). */
    declaredBy?: DeclarationReader;
    /**
     * `one_off`: the input of a person added to a supplementary run for one-off payments, who is
     * paid no salary again (the month is already paid).
     */
    mode?: 'full' | 'one_off';
  },
): Promise<PersonPayPreview> {
  require_(s, p['payroll.result.read']);
  const mode = input.mode ?? 'full';
  const [group] = await s.tx
    .select()
    .from(payrollPayGroups)
    .where(
      and(eq(payrollPayGroups.orgId, s.actor.orgId), eq(payrollPayGroups.id, input.payGroupId)),
    );
  if (!group) throw new NotFoundError();
  const period = payPeriodOf(input.month);
  const version = await settingsOn(s, group.id, period.to);
  if (!version) throw new ConflictError('errors.payrollRun.noSettings');
  const payDate = payDateFor(payDateRuleOf(version), period);
  const attendance = await attendancePeriodOf(s, {
    legalEntityId: group.legalEntityId,
    payGroupId: group.id,
    periodFrom: period.from,
    periodTo: period.to,
  });
  // The run this month's pay will be (or is being) computed in: its id lets the sources answer as
  // they will for it. Never stored.
  const [existing] = await s.tx
    .select()
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRuns.payGroupId, group.id),
        eq(payrollRuns.kind, 'regular'),
        eq(payrollRuns.periodFrom, period.from),
        ne(payrollRuns.status, 'cancelled'),
      ),
    );
  const run: RunRow =
    existing && existing.status === 'draft'
      ? existing
      : ({
          id: '00000000-0000-4000-8000-000000000000',
          orgId: s.actor.orgId,
          payGroupId: group.id,
          legalEntityId: group.legalEntityId,
          kind: 'regular',
          label: null,
          periodFrom: period.from,
          periodTo: period.to,
          payDate,
          status: 'draft',
          attendancePeriodId: attendance?.id ?? null,
        } as unknown as RunRow);
  const empty = (problems: string[], member: Member | null): PersonPayPreview => ({
    input: null,
    problems,
    member,
    period: { from: period.from, to: period.to, payDate },
    attendance: { periodId: attendance?.id ?? null, closed: false, inSnapshot: false },
    sources: [],
    signature: '',
    policyVersionIds: [],
  });
  const members = await loadMembers(s, run);
  const member = members.find((m) => m.personId === input.personId) ?? null;
  if (!member) return empty(['NOT_EMPLOYED_IN_PERIOD'], null);
  const env = await loadEnv(
    s,
    { ...run, attendancePeriodId: attendance?.id ?? null },
    {
      withSnapshot: true,
    },
  );
  const comp = await compensationOf(s, run, member.employmentId);
  if (comp.problems.length > 0 || !comp.statutory) return empty([...comp.problems], member);
  const earlier = (await loadEarlier(s, run, [member.personId])).get(member.personId) ?? [];
  const range =
    earlier.length > 0
      ? earlier.reduce((a, b) => (a.input.period.from < b.input.period.from ? a : b))
      : null;
  const salaryRange = range
    ? (await compensationOf(s, run, member.employmentId, { from: range.input.period.from })).salary
    : comp.salary;
  // As the compute does: a one-off row reads no attendance.
  const tf =
    mode === 'one_off'
      ? { time: null, overtimeMinutes: 0, holidayClaims: 0, inSnapshot: false }
      : await timeFactsOf(env, run, member.personId);
  const { withheld, ...tax } = await taxFactsOf(s, env, member, run, {
    declaredBy: input.declaredBy,
    ifWithheld: 'default',
  });
  const taxMonths = (await taxMonthFactsOf(s, run, env.taxYear, [member.personId])).get(
    member.personId,
  );

  // The registered sources, asked inside a savepoint that is always rolled back.
  const skip = new Set(input.skipSources ?? []);
  let oneOffs: OneOffs = { earnings: [], deductions: [], adjustments: [], sources: [] };
  try {
    await s.tx.transaction(async (inner) => {
      const session = new ScopedSession(inner, s.actor, getFieldCipher());
      let sourceRun = run;
      if (run !== existing) {
        const trusted = new ScopedSession(inner, systemActor(s.actor.orgId), getFieldCipher());
        const [temp] = await trusted.tx
          .insert(payrollRuns)
          .values({
            orgId: s.actor.orgId,
            payGroupId: group.id,
            legalEntityId: group.legalEntityId,
            kind: 'off_cycle',
            label: 'preview',
            periodFrom: period.from,
            periodTo: period.to,
            payDate,
            status: 'draft',
          })
          .returning();
        sourceRun = { ...temp!, kind: mode === 'one_off' ? 'supplementary' : 'regular' } as RunRow;
      }
      const loaded = await loadOneOffs(
        session,
        sourceRun,
        [{ personId: member.personId, employmentId: member.employmentId }],
        { purpose: 'read', skipSources: skip },
      );
      const mine = loaded.get(member.personId);
      if (mine) oneOffs = mine;
      throw new PreviewRollback();
    });
  } catch (error) {
    if (!(error instanceof PreviewRollback) && !isRollback(error)) throw error;
  }

  const assembled = assembleInput({
    mode,
    period: { from: period.from, to: period.to, payDate },
    employeeId: member.employmentId,
    joiningDate: member.joiningDate,
    exitDate: member.exitDate,
    scope: comp.scope,
    salary: comp.salary,
    salaryRange,
    statutory: comp.statutory,
    time: tf.time,
    policy: env.policy.policy,
    tax,
    taxYear: env.taxYear,
    esiPeriodNumber: env.esiPeriodNumber,
    earlier,
    ...taxMonthArgs(taxMonths),
    noLongerOwed: await codesNoLongerOwed(s, [earlier]),
    oneOffEarnings: oneOffs.earnings,
    deductions: oneOffs.deductions,
    skipMonthlyLevies: mode === 'one_off' && env.policy.offCyclePtExempt,
  });
  let built = assembled.input;
  if (tf.overtimeMinutes > 0 || tf.holidayClaims > 0) {
    const first = computeEmployee(env.book, fullMonthInput(built), {
      taxCalculator: salaryTaxCalculator,
    });
    const priced = priceExtras({
      book: env.book,
      scope: built.scope,
      payDate,
      policy: env.policy.policy,
      ordinaryWage: first.facts.wageBases?.['ordinary_rate_wage'] ?? 0n,
      overtimeMinutes: tf.overtimeMinutes,
      holidayClaims: tf.holidayClaims,
      overtimeCategory: env.policy.overtimeCategory,
      holidayWorkCategory: env.policy.holidayWorkCategory,
    });
    built = {
      ...built,
      oneOffEarnings: [...built.oneOffEarnings, ...priced.map((x) => x.earning)],
    };
  }
  const signature = keyedHash(s.actor.orgId, {
    comp: { scope: comp.scope, salary: comp.salary, statutory: comp.statutory },
    member: { j: member.joiningDate, x: member.exitDate, b: member.dateOfBirth },
    attendance: {
      id: env.attendance.period?.id ?? null,
      v: env.attendance.period?.currentVersion ?? null,
      status: env.attendance.period?.status ?? null,
    },
    earlier: earlier.map((e) => e.rowId),
    sources: oneOffs.sources,
    adjustments: oneOffs.adjustments.map((a) => a.id),
    tax,
    policy: env.policy.versionIds,
  });
  return {
    input: built,
    problems: [],
    member,
    period: { from: period.from, to: period.to, payDate },
    attendance: {
      periodId: env.attendance.period?.id ?? null,
      closed: env.attendance.period?.status === 'closed',
      inSnapshot: tf.inSnapshot,
    },
    sources: oneOffs.sources,
    signature,
    policyVersionIds: [...env.policy.versionIds],
    ...(withheld ? { declarationWithheld: true as const } : {}),
  };
}

function isRollback(error: unknown): boolean {
  return error instanceof Error && error.name === 'TransactionRollbackError';
}

export interface WageMonth {
  personId: string;
  /** First day of the pay month. */
  periodFrom: string;
  runIds: string[];
  /** Wage bases summed over the locked runs that computed the month in full. */
  bonusWage: bigint;
  gratuityWage: bigint;
  basicDa: bigint;
  gross: bigint;
  /** Paid days of the month (the largest of those runs). */
  payableDays: string;
  /** Minimum-wage zone and skill the month was paid under (null = not applicable). */
  minimumWage: { zone: string; skill: string } | null;
  /** The work state the month was paid under (minimum wage, professional tax), when known. */
  state: string | null;
}

/**
 * The wage bases of locked (or paid) runs per person and pay month, for a legal entity or chosen
 * people. Needs `payroll.result.read`; the caller checks its own permission and scope first.
 */
export async function wageHistory(
  s: ScopedSession,
  input: { from: string; to: string; legalEntityId?: string; personIds?: string[] },
): Promise<WageMonth[]> {
  require_(s, p['payroll.result.read']);
  if (input.personIds && input.personIds.length === 0) return [];
  const rows = await s.tx
    .select({ row: payrollRunPeople, run: payrollRuns })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRuns.status, ['locked', 'paid']),
        inArray(payrollRuns.kind, ['regular', 'supplementary']),
        eq(payrollRunPeople.mode, 'full'),
        ne(payrollRunPeople.state, 'excluded'),
        gte(payrollRuns.periodFrom, input.from),
        lte(payrollRuns.periodFrom, input.to),
        ...(input.legalEntityId ? [eq(payrollRuns.legalEntityId, input.legalEntityId)] : []),
        ...(input.personIds ? [inArray(payrollRunPeople.personId, input.personIds)] : []),
      ),
    )
    .orderBy(asc(payrollRuns.periodFrom), asc(payrollRuns.lockedAt));
  const out = new Map<string, WageMonth>();
  for (const { row, run } of rows) {
    if (!row.resultEnc || !row.inputEnc) continue;
    const result = fromJson<EmployeeResult>(await unseal(s, SEAL.result, row.resultEnc));
    if (result.status !== 'ok') continue;
    const stored = fromJson<PeriodInput>(await unseal(s, SEAL.input, row.inputEnc));
    const bases = result.facts.wageBases ?? {};
    const key = `${row.personId}:${run.periodFrom}`;
    const days = result.facts.time?.payableDays ?? '0';
    const prev = out.get(key);
    const more = (a: string, b: string) => (textToMilli(a) >= textToMilli(b) ? a : b);
    out.set(key, {
      personId: row.personId,
      periodFrom: run.periodFrom,
      runIds: [...(prev?.runIds ?? []), run.id],
      bonusWage: (prev?.bonusWage ?? 0n) + (bases['bonus_wage'] ?? 0n),
      gratuityWage: (prev?.gratuityWage ?? 0n) + (bases['gratuity_wage'] ?? 0n),
      basicDa: (prev?.basicDa ?? 0n) + (bases['basic_da'] ?? 0n),
      gross: (prev?.gross ?? 0n) + result.totals.gross,
      payableDays: prev ? more(prev.payableDays, days) : days,
      minimumWage: stored.statutory.minimumWage
        ? { zone: stored.statutory.minimumWage.zone, skill: stored.statutory.minimumWage.skill }
        : null,
      state: stored.scope.state ?? null,
    });
  }
  return [...out.values()];
}

/** One locked or paid run that paid a person's month in full. */
export interface PaidMonth {
  periodFrom: string;
  rowId: string;
  /** Held in that run and not released since: nothing of it has reached the person. */
  unreleasedHold: boolean;
  /** Net pay of the row as computed then. */
  net: bigint;
  /** The input the run computed from (its history rebuilt), and the attendance days it covered. */
  input: EmployeeInput;
  attendanceFrom: string | null;
  attendanceTo: string | null;
}

/**
 * A person's months from `from` on that locked runs computed in full. Needs `payroll.result.read`;
 * the caller checks its own permission and scope for the person first.
 */
export async function paidMonthsFrom(
  s: ScopedSession,
  input: { personId: string; from: string },
): Promise<PaidMonth[]> {
  require_(s, p['payroll.result.read']);
  const rows = await s.tx
    .select({ row: payrollRunPeople, run: payrollRuns })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.personId, input.personId),
        eq(payrollRunPeople.mode, 'full'),
        ne(payrollRunPeople.state, 'excluded'),
        inArray(payrollRuns.status, ['locked', 'paid']),
        inArray(payrollRuns.kind, ['regular', 'supplementary']),
        gte(payrollRuns.periodFrom, input.from),
      ),
    )
    .orderBy(asc(payrollRuns.periodFrom), asc(payrollRuns.lockedAt));
  const out: PaidMonth[] = [];
  for (const { row, run } of rows) {
    if (!row.resultEnc || !row.inputEnc) continue;
    const result = fromJson<EmployeeResult>(await unseal(s, SEAL.result, row.resultEnc));
    if (result.status !== 'ok') continue;
    const extras = row.extrasEnc
      ? fromJson<RowExtras>(await unseal(s, SEAL.extras, row.extrasEnc))
      : null;
    let unreleasedHold = false;
    if (row.state === 'held') {
      const [release] = await s.tx
        .select({ id: payrollRunPeople.id })
        .from(payrollRunPeople)
        .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
        .where(
          and(
            eq(payrollRunPeople.releasesRowId, row.id),
            paidReleaseWhere(payrollRunPeople),
            inArray(payrollRuns.status, ['locked', 'paid']),
          ),
        )
        .limit(1);
      unreleasedHold = !release;
    }
    out.push({
      periodFrom: run.periodFrom,
      rowId: row.id,
      unreleasedHold,
      net: result.totals.net,
      // Stored without its history, which arrears and late loss of pay are worked from.
      input: {
        ...fromJson<EmployeeInput>(await unseal(s, SEAL.input, row.inputEnc)),
        history: rebuildHistory(
          await loadEarlierByIds(
            s,
            (extras?.historyRefs ?? []).map((h) => h.rowId),
          ),
          extras?.historyRefs ?? [],
        ),
      },
      attendanceFrom: extras?.time.attendanceFrom ?? null,
      attendanceTo: extras?.time.attendanceTo ?? null,
    });
  }
  return out;
}

export interface HeldPay {
  /** The held row (payroll_run_people) and its run. */
  rowId: string;
  runId: string;
  periodFrom: string;
  /** The held net pay as computed then. */
  net: bigint;
  /** The locked or paid run that released it, if any. */
  releasedInRunId: string | null;
}

/**
 * A person's pay held in locked runs, and where it was released. Needs `payroll.result.read`; the
 * caller checks its own permission and scope for the person first.
 */
export async function heldPayOf(s: ScopedSession, input: { personId: string }): Promise<HeldPay[]> {
  require_(s, p['payroll.result.read']);
  const rows = await s.tx
    .select({ row: payrollRunPeople, run: payrollRuns })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.personId, input.personId),
        eq(payrollRunPeople.state, 'held'),
        inArray(payrollRuns.status, ['locked', 'paid']),
      ),
    )
    .orderBy(asc(payrollRuns.periodFrom));
  const out: HeldPay[] = [];
  for (const { row, run } of rows) {
    const result = row.resultEnc
      ? fromJson<EmployeeResult>(await unseal(s, SEAL.result, row.resultEnc))
      : null;
    const [release] = await s.tx
      .select({ runId: payrollRunPeople.runId })
      .from(payrollRunPeople)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
      .where(
        and(
          eq(payrollRunPeople.releasesRowId, row.id),
          paidReleaseWhere(payrollRunPeople),
          inArray(payrollRuns.status, ['locked', 'paid']),
        ),
      )
      .limit(1);
    out.push({
      rowId: row.id,
      runId: run.id,
      periodFrom: run.periodFrom,
      net: result && result.status === 'ok' ? result.totals.net : 0n,
      releasedInRunId: release?.runId ?? null,
    });
  }
  return out;
}
