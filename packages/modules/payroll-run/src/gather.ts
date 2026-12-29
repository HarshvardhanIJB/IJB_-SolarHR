import { and, asc, desc, eq, gte, inArray, ne, sql } from '@solarhr/db/orm';
import {
  legalEntities,
  payrollPayGroups,
  payrollRunPeople,
  payrollRuns,
  periodCloseSnapshotPeople,
  type Database,
  type StatutoryWorkFigures,
  settlementOvertimeOwed,
  settlements,
} from '@solarhr/db';
import { ConflictError, NotFoundError, getFieldCipher, type ScopedSession } from '@solarhr/core';
import {
  employmentFactsList,
  payrollInputFor,
  type EmploymentFacts,
  type PayrollInputParts,
} from '@solarhr/module-compensation';
import { lossOfPay } from '@solarhr/module-leave';
import { joiningTaxDeclaration } from '@solarhr/module-onboarding';
import {
  payableDays,
  periodsFor,
  type PayableDaysResult,
  type PeriodRow,
} from '@solarhr/module-period-close';
import {
  fromJson,
  toJson,
  type DeductionInput,
  type EmployeeResult,
  type OneOffEarning,
  type PeriodInput,
} from '@solarhr/payroll';
import {
  RulesError,
  addDays,
  compileFormula,
  daysInclusive,
  evaluateFormula,
  toDecimal,
  type RuleBook,
} from '@solarhr/rules';
import { approvedAdjustments } from './adjustments';
import { taxDeclarationSource, type DeclarationAnswer } from './declarations';
import { COUNTRY, SEAL } from './constants';
import { delegated, unseal } from './context';
import { ageBandOf, policyBook, readPolicy, type PolicySettings } from './policy';
import {
  addMonths,
  attendancePeriodsFor,
  endedOnLastDay,
  lossAfter,
  monthOf,
  payMonthOfAttendance,
  payPeriodOf,
  textToMilli,
  type AttendanceRule,
  type EarlierRow,
  type TaxFacts,
  type TimeFacts,
} from './pure';
import { settingsOn } from './groups';
import type { EntityOpeningMonth } from './opening-facts';
import {
  listPayrollInputSources,
  type PayrollInputItem,
  type PayrollSourcePerson,
  type PayrollSourcePurpose,
} from './sources';
import type { OvertimeComparison } from './pure/extras';

/*
 * Loading what a run needs, through the other modules' exported functions only, under a session that
 * keeps the actor's user id and adds just the grants each read needs. The checks, the compute and
 * the stale test all read through here, so they agree.
 */

export type RunRow = typeof payrollRuns.$inferSelect;
export type RunPersonRow = typeof payrollRunPeople.$inferSelect;

export const READ_GRANTS = {
  comp: ['compensation.payroll_input.read'],
  period: ['period.period.read', 'period.snapshot.read'],
  lop: ['leave.export.read'],
  tax: ['onboarding.case.read', 'sensitive.salary.reveal'],
} as const;

/** The plain-words content kept with each person's row (sealed). */
export interface RowExtras {
  format: 'solarhr.payroll-run-extras/1';
  historyRefs: { rowId: string; periodFrom: string; lopDays: string }[];
  reversalsApplied: { payPeriodFrom: string; milli: number }[];
  unplaced: { payPeriodFrom: string; kind: 'late_lop' | 'reversal' }[];
  sources: {
    key: string;
    label: string;
    items: { code: string; label: string; kind: string; amount: bigint }[];
  }[];
  adjustments: { id: string; label: string; kind: string; amount: bigint; reason: string }[];
  priced: { code: string; label: string; explain: string[]; versionIds: string[] }[];
  /** For HR: what an eligible person is paid beside the statutory figure. Never on a payslip. */
  overtimeComparison?: OvertimeComparison;
  time: {
    attendanceFrom: string | null;
    attendanceTo: string | null;
    inSnapshot: boolean;
    daysAfterCutOff: number;
    overtimeMinutes: number;
    holidayClaims: number;
    /** Statutory overtime of someone eligible for it; absent on rows computed before it. */
    overtimeStatutory?: StatutoryWorkFigures | null;
    offDayClaims?: number;
    lateLop: { payPeriodFrom: string; milli: number }[];
    reversals: { payPeriodFrom: string; milli: number }[];
  };
  notes: string[];
  /** The input counted months paid outside this product (a payslip says so). */
  broughtIn?: boolean;
}

export interface Member {
  employmentId: string;
  personId: string;
  personName: string;
  employeeCode: string | null;
  joiningDate: string;
  exitDate: string | null;
  gradeCode: string;
  departmentId: string;
  dateOfBirth: string | null;
}

type Narrowing = { gradeCodes?: string[] | undefined; departmentIds?: string[] | undefined };

/** The membership rule of a pay group for a period: employed any day of it, in the entity, within the narrowing. */
function inGroup(
  f: EmploymentFacts,
  run: Pick<RunRow, 'legalEntityId' | 'periodFrom' | 'periodTo'>,
  narrowing: Narrowing,
): boolean {
  return (
    f.legalEntityId === run.legalEntityId &&
    f.startDate <= run.periodTo &&
    (f.endDate === null || f.endDate >= run.periodFrom) &&
    (!narrowing.gradeCodes?.length || narrowing.gradeCodes.includes(f.gradeCode)) &&
    (!narrowing.departmentIds?.length || narrowing.departmentIds.includes(f.departmentId))
  );
}

/** The pay group of the entity that would pay the person for the period, or null. */
export async function payGroupOfPerson(
  s: ScopedSession,
  input: {
    personId: string;
    /** The live employment row, where only that job's pay group is wanted. */
    employmentId?: string | undefined;
    legalEntityId: string;
    periodFrom: string;
    periodTo: string;
  },
): Promise<string | null> {
  const groups = await s.tx
    .select({ id: payrollPayGroups.id })
    .from(payrollPayGroups)
    .where(
      and(
        eq(payrollPayGroups.orgId, s.actor.orgId),
        eq(payrollPayGroups.legalEntityId, input.legalEntityId),
      ),
    )
    .orderBy(asc(payrollPayGroups.id));
  const facts = await employmentFactsList(
    delegated(s, READ_GRANTS.comp),
    input.periodTo,
    'compensation.payroll_input.read',
    input.employmentId
      ? sql`e.person_id = ${input.personId}::uuid and e.id = ${input.employmentId}::uuid`
      : sql`e.person_id = ${input.personId}::uuid`,
  );
  for (const group of groups) {
    const narrowing = (await settingsOn(s, group.id, input.periodTo))?.narrowing ?? {};
    if (facts.some((f) => inGroup(f, input, narrowing))) return group.id;
  }
  return null;
}

/** The people a pay group pays for a period: employed any day of it, in the group's entity, within its narrowing. */
export async function loadMembers(
  s: ScopedSession,
  run: Pick<RunRow, 'legalEntityId' | 'periodFrom' | 'periodTo' | 'payGroupId'>,
): Promise<Member[]> {
  const version = await settingsOn(s, run.payGroupId, run.periodTo);
  const narrowing = version?.narrowing ?? {};
  const facts = await employmentFactsList(
    delegated(s, READ_GRANTS.comp),
    run.periodTo,
    'compensation.payroll_input.read',
  );
  return facts
    .filter((f: EmploymentFacts) => inGroup(f, run, narrowing))
    .map((f) => ({
      employmentId: f.employmentId,
      personId: f.personId,
      personName: f.personName,
      employeeCode: f.employeeCode,
      joiningDate: f.startDate,
      exitDate: f.endDate,
      gradeCode: f.gradeCode,
      departmentId: f.departmentId,
      dateOfBirth: f.dateOfBirth,
    }))
    .sort((a, b) => (a.personName < b.personName ? -1 : a.personName > b.personName ? 1 : 0));
}

/**
 * WP-39: a former employee of the run's legal entity: their latest employment in it ended before the
 * run's period, and no employment in the entity overlaps the period (they are no member of any of
 * its groups for that month). A later employment elsewhere (another entity, or this one after the
 * period) does not make them a member. `exitDate` is the last day of the ended employment.
 */
export interface FormerMember extends Member {
  exitDate: string;
}

/** Former employees of the run's legal entity for its period, by person (all, or the given people). */
export async function loadFormerMembers(
  s: ScopedSession,
  run: Pick<RunRow, 'legalEntityId' | 'periodFrom' | 'periodTo'>,
  personIds?: readonly string[],
): Promise<Map<string, FormerMember>> {
  const out = new Map<string, FormerMember>();
  if (personIds && personIds.length === 0) return out;
  const facts = await employmentFactsList(
    delegated(s, READ_GRANTS.comp),
    run.periodTo,
    'compensation.payroll_input.read',
    personIds
      ? sql`e.person_id in (${sql.join(
          personIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`
      : undefined,
  );
  const inEntity = facts.filter((f) => f.legalEntityId === run.legalEntityId);
  const member = new Set(
    inEntity
      .filter(
        (f) => f.startDate <= run.periodTo && (f.endDate === null || f.endDate >= run.periodFrom),
      )
      .map((f) => f.personId),
  );
  for (const f of inEntity) {
    if (member.has(f.personId) || f.endDate === null || f.endDate >= run.periodFrom) continue;
    const had = out.get(f.personId);
    if (had && had.exitDate >= f.endDate) continue;
    out.set(f.personId, {
      employmentId: f.employmentId,
      personId: f.personId,
      personName: f.personName,
      employeeCode: f.employeeCode,
      joiningDate: f.startDate,
      exitDate: f.endDate,
      gradeCode: f.gradeCode,
      departmentId: f.departmentId,
      dateOfBirth: f.dateOfBirth,
    });
  }
  return out;
}

/**
 * WP-39: the pay group of a legal entity that last paid each person: the group of the latest locked
 * or paid run (by period, then lock time) with a row for them that was not left out. A former
 * employee is paid after exit through a supplementary run of that group. Reads only.
 */
export async function lastPayGroups(
  s: ScopedSession,
  input: { legalEntityId: string; personIds: readonly string[] },
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (input.personIds.length === 0) return out;
  const rows = await s.tx
    .select({ personId: payrollRunPeople.personId, payGroupId: payrollRuns.payGroupId })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .innerJoin(payrollPayGroups, eq(payrollPayGroups.id, payrollRuns.payGroupId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRuns.legalEntityId, input.legalEntityId),
        inArray(payrollRunPeople.personId, [...input.personIds]),
        inArray(payrollRuns.status, ['locked', 'paid']),
        ne(payrollRunPeople.state, 'excluded'),
        ne(payrollRunPeople.mode, 'release'),
      ),
    )
    .orderBy(desc(payrollRuns.periodFrom), desc(payrollRuns.lockedAt), asc(payrollRuns.id));
  for (const r of rows) if (!out.has(r.personId)) out.set(r.personId, r.payGroupId);
  return out;
}

export interface AttendanceEnv {
  /**
   * Leavers this month's extra work is owed to after exit, as `person|employment` of the job the
   * settlement ended: the run leaves it out for that job only, never for a later one, and still does
   * if its end date is corrected afterwards.
   */
  owedAfterExit?: ReadonlySet<string>;
  period: PeriodRow | null;
  payable: PayableDaysResult | null;
  /** True when the attendance period has the same dates as the pay period (working-day counts then apply). */
  aligned: boolean;
  rule: AttendanceRule;
  /** The pay period an attendance period (given by its first day) is paid in. */
  payPeriodFromOf(attendanceFrom: string): Promise<string | null>;
}

export interface RunEnv {
  book: RuleBook;
  policy: PolicySettings;
  taxYear: { start: string; end: string; label: string | null };
  defaultRegime: 'new' | 'old';
  esiPeriodNumber: string | null;
  attendance: AttendanceEnv;
}

/**
 * The close record of people whose last working day fell inside its period but was recorded after
 * the close: the days after it, and the loss of pay the record holds for them, taken out (see
 * `endedOnLastDay`). `lastDays` is the end the pay is prorated to, however the exit was raised: that
 * of the job asked about, since a person may have been rehired or hold a second one.
 */
export async function closedToLastDay(
  s: ScopedSession,
  payable: PayableDaysResult,
  lastDays: ReadonlyMap<string, string | null>,
): Promise<PayableDaysResult> {
  const left = payable.people.flatMap((p) => {
    const lastDay = lastDays.get(p.personId);
    return lastDay && lastDay < p.employedTo ? [{ person: p, lastDay }] : [];
  });
  if (left.length === 0) return payable;
  const personIds = left.map((x) => x.person.personId);
  const register = await lossOfPay(delegated(s, READ_GRANTS.lop), {
    from: payable.period.from,
    to: payable.period.to,
    personIds,
  });
  const records = await s.tx
    .select({
      personId: periodCloseSnapshotPeople.personId,
      netted: periodCloseSnapshotPeople.nettedReversalIds,
    })
    .from(periodCloseSnapshotPeople)
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, s.actor.orgId),
        eq(periodCloseSnapshotPeople.snapshotId, payable.snapshotId),
        inArray(periodCloseSnapshotPeople.personId, personIds),
      ),
    );
  const ended = new Map(
    left.map(({ person: p, lastDay }) => {
      const mine = <T extends { personId: string }>(rows: readonly T[]) =>
        rows.filter((r) => r.personId === p.personId);
      const from = addDays(lastDay, 1);
      return [
        p.personId,
        endedOnLastDay(p.milli, {
          daysMilli:
            daysInclusive(from > p.employedFrom ? from : p.employedFrom, p.employedTo) * 1000,
          lossMilli: lossAfter(
            lastDay,
            p.employedTo,
            mine(register.days).map((d) => ({ ...d, date: d.workDate })),
            mine(register.reversalsOfDays).map((r) => ({ ...r, date: r.originalWorkDate })),
            new Set(mine(records).flatMap((r) => r.netted)),
          ),
        }),
      ] as const;
    }),
  );
  return {
    ...payable,
    people: payable.people.map((p) => {
      const milli = ended.get(p.personId);
      return milli ? { ...p, milli } : p;
    }),
  };
}

/** `esi.contribution_period` for a pay date ("1" or "2"), when it can be read. */
export function esiPeriodOf(book: RuleBook, date: string): string | null {
  try {
    const resolution = book.resolve('esi', { date, scope: { country: COUNTRY } });
    const spec = book.pack('esi').fields.find((f) => f.name === 'contribution_period');
    if (spec?.kind !== 'formula') return null;
    const compiled = compileFormula(
      resolution.formula('contribution_period').source,
      book.formulaEnv(spec.variables),
      { result: spec.result },
    );
    const out = evaluateFormula(compiled, {
      date,
      variables: { pay_date: date },
      rules: book.session().rules({ date, scope: { country: COUNTRY } }),
    });
    return out.value.t === 'number' ? toDecimal(out.value.v, 4).text : null;
  } catch {
    return null;
  }
}

/** Opening months as the input assembly takes them: each with its contribution period. */
export function openingArgs(env: RunEnv, months: readonly EntityOpeningMonth[]) {
  return months.map((m) => ({
    ...m,
    // The period of the month itself (its last day), as a run of that month would have read it.
    esiPeriod: esiPeriodOf(env.book, payPeriodOf(m.month).to),
  }));
}

/** Reads the facts every person of the run shares: rules, policy, tax year, the attendance period and its snapshot. */
export async function loadEnv(
  s: ScopedSession,
  run: RunRow,
  options: { withSnapshot: boolean },
): Promise<RunEnv> {
  const book = await policyBook(s);
  const policy = readPolicy(book, run.payDate);
  let taxYear: RunEnv['taxYear'] = { start: run.periodFrom, end: run.periodTo, label: null };
  let defaultRegime: 'new' | 'old' = 'new';
  try {
    const r = book.resolve('income_tax', { date: run.payDate, scope: { country: COUNTRY } });
    taxYear = {
      start: r.date('tax_year_start'),
      end: r.date('tax_year_end'),
      label: r.text('tax_year'),
    };
    defaultRegime = r.text('default_regime') === 'old' ? 'old' : 'new';
  } catch (error) {
    // No rule for the date: the engine reports it for each person. A rule that cannot be read fails
    // the run, which would otherwise take every declaration as absent.
    if (!(error instanceof RulesError && (error.code === 'NO_RULE' || error.code === 'NO_REGIME')))
      throw error;
  }
  const esiPeriodNumber = esiPeriodOf(book, run.payDate);

  const version = await settingsOn(s, run.payGroupId, run.periodTo);
  const rule = (version?.attendanceRule ?? 'period_ending_in_month') as AttendanceRule;
  const d = delegated(s, READ_GRANTS.period);
  let period: PeriodRow | null = null;
  if (run.attendancePeriodId) {
    const rows = await periodsFor(d, {
      legalEntityId: run.legalEntityId,
      from: run.periodFrom,
      to: run.periodTo,
    });
    period = rows.find((r) => r.id === run.attendancePeriodId) ?? null;
    if (!period) {
      const all = await periodsFor(d, {
        legalEntityId: run.legalEntityId,
        from: addMonths(monthOf(run.periodFrom), -2) + '-01',
        to: payPeriodOf(addMonths(monthOf(run.periodFrom), 2)).to,
      });
      period = all.find((r) => r.id === run.attendancePeriodId) ?? null;
    }
  }
  let payable: PayableDaysResult | null = null;
  if (options.withSnapshot && period && period.status === 'closed') {
    payable = await payableDays(d, { periodId: period.id });
  }
  // Leavers whose settlement went ahead without this month's extra work: it is owed to them and
  // paid after exit, so no run of the month pays it as well.
  const owedAfterExit = new Set(
    period
      ? (
          await s.tx
            .select({
              personId: settlementOvertimeOwed.personId,
              employmentId: settlements.employmentId,
            })
            .from(settlementOvertimeOwed)
            .innerJoin(settlements, eq(settlements.id, settlementOvertimeOwed.settlementId))
            .where(
              and(
                eq(settlementOvertimeOwed.orgId, s.actor.orgId),
                eq(settlementOvertimeOwed.legalEntityId, run.legalEntityId),
                eq(settlementOvertimeOwed.periodFrom, period.fromDate),
                inArray(settlements.status, ['approved', 'paid']),
              ),
            )
        ).map((r) => `${r.personId}|${r.employmentId}`)
      : [],
  );
  const cache = new Map<string, string | null>();
  return {
    book,
    policy,
    taxYear,
    defaultRegime,
    esiPeriodNumber,
    attendance: {
      period,
      payable,
      owedAfterExit,
      aligned: !!period && period.fromDate === run.periodFrom && period.toDate === run.periodTo,
      rule,
      async payPeriodFromOf(attendanceFrom: string) {
        if (cache.has(attendanceFrom)) return cache.get(attendanceFrom) ?? null;
        const rows = await periodsFor(d, {
          legalEntityId: run.legalEntityId,
          from: attendanceFrom,
          to: attendanceFrom,
        });
        const att = rows.find((r) => r.fromDate === attendanceFrom);
        const out = att
          ? payPeriodOf(payMonthOfAttendance({ from: att.fromDate, to: att.toDate }, rule)).from
          : null;
        cache.set(attendanceFrom, out);
        return out;
      },
    },
  };
}

/** The attendance period a pay month reads, by the group's rule (null when no cycle covers it). */
export async function attendancePeriodOf(
  s: ScopedSession,
  input: { legalEntityId: string; payGroupId: string; periodFrom: string; periodTo: string },
): Promise<PeriodRow | null> {
  const version = await settingsOn(s, input.payGroupId, input.periodTo);
  const rule = (version?.attendanceRule ?? 'period_ending_in_month') as AttendanceRule;
  const d = delegated(s, READ_GRANTS.period);
  const rows = await periodsFor(d, {
    legalEntityId: input.legalEntityId,
    from: input.periodFrom,
    to: input.periodTo,
  });
  const picked = attendancePeriodsFor(
    rows.map((r) => ({ from: r.fromDate, to: r.toDate, row: r })),
    monthOf(input.periodFrom),
    rule,
  );
  return picked[0]?.row ?? null;
}

/** What period close handed over for a person, mapped to the pay periods it belongs to. */
export async function timeFactsOf(
  s: ScopedSession,
  env: RunEnv,
  /** The job being paid: the record ends on its last day, not on that of another of theirs. */
  member: Pick<Member, 'personId' | 'exitDate'> & { employmentId?: string },
): Promise<{
  time: TimeFacts | null;
  overtimeMinutes: number;
  holidayClaims: number;
  overtimeStatutory: StatutoryWorkFigures | null;
  offDayClaims: number;
  inSnapshot: boolean;
}> {
  const payable = env.attendance.payable;
  const closed = payable?.people.find((p) => p.personId === member.personId);
  const row =
    payable && closed
      ? (
          await closedToLastDay(
            s,
            { ...payable, people: [closed] },
            new Map([[member.personId, member.exitDate]]),
          )
        ).people[0]
      : undefined;
  if (!row)
    return {
      time: null,
      overtimeMinutes: 0,
      holidayClaims: 0,
      overtimeStatutory: null,
      offDayClaims: 0,
      inSnapshot: false,
    };
  const late = new Map<string, number>();
  for (const l of row.lateLop) {
    const at = await env.attendance.payPeriodFromOf(l.periodFrom);
    if (at) late.set(at, (late.get(at) ?? 0) + l.milliDays);
  }
  const rev = new Map<string, number>();
  for (const r of row.earlierReversals) {
    const at = await env.attendance.payPeriodFromOf(r.periodFrom);
    if (at) rev.set(at, (rev.get(at) ?? 0) + r.milliDays);
  }
  const owed =
    env.attendance.owedAfterExit?.has(`${member.personId}|${member.employmentId}`) ?? false;
  return {
    time: {
      lopMilli: row.milli.lop,
      workingDays: env.attendance.aligned
        ? {
            inPeriodMilli: row.milli.workingDaysInPeriod,
            employedMilli: row.milli.workingDaysEmployed,
          }
        : null,
      lateLop: [...late.entries()].map(([payPeriodFrom, milli]) => ({ payPeriodFrom, milli })),
      reversals: [...rev.entries()].map(([payPeriodFrom, milli]) => ({ payPeriodFrom, milli })),
    },
    overtimeMinutes: owed ? 0 : row.overtimeMinutes,
    holidayClaims: owed ? 0 : row.holidayWorkExtraPay.length,
    overtimeStatutory: owed ? null : row.overtimeStatutory,
    offDayClaims: owed ? 0 : row.holidayWorkExtraPay.length,
    inSnapshot: true,
  };
}

/**
 * Tax regime and declared amounts for the run's tax year. The yearly declaration comes from the
 * registered source; where there is none, the joining declaration counts in the tax year the person
 * joined in, else the pack's default regime with nothing declared. The joining declaration (an
 * earlier employer's pay and tax, the declared heads, the regime) is for the joining date's tax year
 * only: in a later year it would count the earlier employer again and assume the deductions for
 * ever. The run's checks name the people whose only declaration is from an earlier year.
 *
 * Where the source may not show the signed-in user the declaration, this fails: a run computed
 * without it would deduct the wrong tax. A preview that asks for it instead (`ifWithheld:
 * 'default'`) is worked on the default with nothing declared, and marked.
 */
export async function taxFactsOf(
  s: ScopedSession,
  env: RunEnv,
  member: Member,
  run: Pick<RunRow, 'periodTo' | 'payDate'>,
  options: {
    /** Replaces the registered source (a preview of a draft declaration). */
    declaredBy?: DeclarationReader | undefined;
    ifWithheld?: 'fail' | 'default';
    /**
     * The regime applied in the months paid before this product (opening figures): what applies
     * where the person has chosen nothing.
     */
    openingRegime?: 'new' | 'old' | undefined;
    /** Nothing read here is shown to anyone (see `DeclarationQuery.unseen`). */
    unseen?: boolean | undefined;
  } = {},
): Promise<TaxFacts & { withheld?: true }> {
  const person = {
    ageBand: ageBandOf(member.dateOfBirth, run.periodTo, env.policy.ageBands),
    resident: env.policy.resident,
    taxYear: env.taxYear.label,
  };
  const declarationFor = options.declaredBy ?? taxDeclarationSource()?.declarationFor;
  const policyMonth = env.policy.policy.tax?.proofsRequiredFromMonth;
  const yearly =
    declarationFor && env.taxYear.label !== null
      ? await declarationFor(s, {
          personId: member.personId,
          taxYear: { start: env.taxYear.start, end: env.taxYear.end, label: env.taxYear.label },
          payDate: run.payDate,
          ...(policyMonth !== undefined ? { policyProofsFromMonth: policyMonth } : {}),
          ...(options.unseen ? { unseen: true } : {}),
        })
      : null;
  if (yearly === 'withheld') {
    if (options.ifWithheld !== 'default')
      throw new ConflictError('errors.payrollRun.declarationWithheld');
    return {
      ...person,
      regime: options.openingRegime ?? env.defaultRegime,
      claims: {},
      previousEmployers: [],
      withheld: true,
    };
  }
  if (yearly)
    return {
      ...person,
      regime: yearly.regime ?? options.openingRegime ?? env.defaultRegime,
      claims: Object.fromEntries(Object.entries(yearly.claims).map(([k, v]) => [k, v.declared])),
      previousEmployers: yearly.previousEmployers,
      declared: yearly,
    };
  const read = await joiningTaxDeclaration(delegated(s, READ_GRANTS.tax), member.personId, {
    reason: 'Tax set-up for a payroll run',
    ...(options.unseen ? { unseen: true } : {}),
  });
  const declaration = read && declaredForYear(read.taxYear, env.taxYear) ? read : null;
  return {
    ...person,
    regime:
      declaration?.regime === 'old' || declaration?.regime === 'new'
        ? declaration.regime
        : (options.openingRegime ?? env.defaultRegime),
    claims: declaration ? { ...declaration.heads } : {},
    previousEmployers: declaration?.previousEmployer
      ? [
          {
            grossSalary: declaration.previousEmployer.incomePaise,
            exemptions: 0n,
            professionalTax: 0n,
            tds: declaration.previousEmployer.taxDeductedPaise,
          },
        ]
      : [],
  };
}

/** How a declaration is read for one person and payment (the registered source's own method). */
export type DeclarationReader = (
  s: ScopedSession,
  query: Parameters<NonNullable<ReturnType<typeof taxDeclarationSource>>['declarationFor']>[1],
) => Promise<DeclarationAnswer>;

/** Whether a declaration of this tax year applies to a run of that one (both known, the same year). */
export function declaredForYear(
  declared: { start: string; end: string } | null,
  runYear: { start: string; end: string; label: string | null },
): boolean {
  return (
    declared !== null &&
    runYear.label !== null &&
    declared.start === runYear.start &&
    declared.end === runYear.end
  );
}

export interface OneOffs {
  earnings: OneOffEarning[];
  deductions: DeductionInput[];
  adjustments: RowExtras['adjustments'];
  sources: RowExtras['sources'];
}

/** The one-offs of every person: approved adjustments and registered input sources. */
export async function loadOneOffs(
  s: ScopedSession,
  run: RunRow,
  people: readonly PayrollSourcePerson[],
  options: { purpose: PayrollSourcePurpose; skipSources?: ReadonlySet<string> },
): Promise<Map<string, OneOffs>> {
  const out = new Map<string, OneOffs>();
  const get = (id: string): OneOffs => {
    let o = out.get(id);
    if (!o) {
      o = { earnings: [], deductions: [], adjustments: [], sources: [] };
      out.set(id, o);
    }
    return o;
  };
  const seq = new Map<string, number>();
  const next = (personId: string, key: string) => {
    const k = `${personId}:${key}`;
    const n = (seq.get(k) ?? 0) + 1;
    seq.set(k, n);
    return n;
  };
  for (const a of await approvedAdjustments(s, run.id)) {
    const o = get(a.personId);
    const code = `adj.${a.type.key}.${next(a.personId, a.type.key)}`;
    if (a.type.kind === 'earning') {
      o.earnings.push({
        code,
        labelKey: a.type.label,
        amount: a.amount,
        category: a.type.category ?? 'other_allowances',
        taxable: a.type.taxable,
      });
    } else {
      o.deductions.push({
        code,
        labelKey: a.type.label,
        amount: a.amount,
        type: a.type.recoveryType ?? 'other',
        section: a.type.kind === 'deduction' ? 'deduction' : 'recovery',
        ...(a.type.cooperative ? { cooperative: true } : {}),
      });
    }
    o.adjustments.push({
      id: a.id,
      label: a.type.label,
      kind: a.type.kind,
      amount: a.amount,
      reason: a.reason,
    });
  }
  for (const source of listPayrollInputSources()) {
    if (options.skipSources?.has(source.key)) continue;
    const loaded = await source.load(s, {
      run: {
        id: run.id,
        kind: run.kind as 'regular' | 'supplementary' | 'off_cycle',
        legalEntityId: run.legalEntityId,
        periodFrom: run.periodFrom,
        periodTo: run.periodTo,
        payDate: run.payDate,
      },
      people: [...people],
      purpose: options.purpose,
    });
    for (const [personId, items] of loaded) {
      if (items.length === 0) continue;
      const o = get(personId);
      o.sources.push({
        key: source.key,
        label: source.label,
        items: items.map((i) => ({ code: i.code, label: i.label, kind: i.kind, amount: i.amount })),
      });
      for (const item of items) applyItem(o, source.key, item);
    }
  }
  return out;
}

function applyItem(o: OneOffs, sourceKey: string, item: PayrollInputItem): void {
  const code = `src.${sourceKey}.${item.code}`;
  if (item.kind === 'earning') {
    o.earnings.push({
      code,
      labelKey: item.label,
      amount: item.amount,
      category: item.category ?? 'other_allowances',
      taxable: item.taxable ?? true,
    });
  } else {
    o.deductions.push({
      code,
      labelKey: item.label,
      amount: item.amount,
      type: item.recoveryType ?? 'other',
      section: item.kind === 'deduction' ? 'deduction' : 'recovery',
      ...(item.cooperative ? { cooperative: true } : {}),
    });
  }
}

/** Compensation parts for one person (salary, statutory settings, scope, problems). */
export function compensationOf(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom' | 'periodTo' | 'payDate'>,
  employmentId: string,
  range?: { from: string },
  /** WP-39: `salary: false` reads scope and contribution settings only (no pay is decrypted). */
  options: { salary?: boolean } = {},
): Promise<PayrollInputParts> {
  return payrollInputFor(
    delegated(s, READ_GRANTS.comp),
    employmentId,
    {
      from: range?.from ?? run.periodFrom,
      to: run.periodTo,
      payDate: run.payDate,
    },
    options,
  );
}

/** Earlier locked rows of people, newest periods last, decoded for assembly. */
export interface TaxMonthFacts {
  /** Periods (first day) of locked regular runs of a pay group the person belonged to for that period. */
  groupLockedPeriods: string[];
  /** Months ('YYYY-MM') the person was employed in but in no pay group. */
  monthsWithoutPayGroup: string[];
}

/**
 * Tax first year (missing month): for each person, which earlier periods of this tax year their own
 * pay group locked a regular run for (so a period without their row is known to have paid nothing),
 * and the calendar months they were employed in but in no pay group (nobody decided their pay).
 * Membership is judged month by month with the rule a run uses, so a transfer is judged against the
 * group the person was in then. Reads only; `legalEntityId` limits both to one employer (after exit).
 */
export async function taxMonthFactsOf(
  s: ScopedSession,
  run: Pick<RunRow, 'periodFrom'>,
  taxYear: { start: string; end: string },
  personIds: readonly string[],
  options: { legalEntityId?: string } = {},
): Promise<Map<string, TaxMonthFacts>> {
  const out = new Map<string, TaxMonthFacts>();
  if (personIds.length === 0) return out;
  const wanted = new Set(personIds);
  for (const id of personIds) out.set(id, { groupLockedPeriods: [], monthsWithoutPayGroup: [] });
  const facts = async (date: string) =>
    (
      await employmentFactsList(
        delegated(s, READ_GRANTS.comp),
        date,
        'compensation.payroll_input.read',
      )
    ).filter((f: EmploymentFacts) => wanted.has(f.personId));

  // Locked regular runs of the year before this period, and who each one's group took.
  const locked = await s.tx
    .select({
      periodFrom: payrollRuns.periodFrom,
      periodTo: payrollRuns.periodTo,
      payGroupId: payrollRuns.payGroupId,
      legalEntityId: payrollRuns.legalEntityId,
    })
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRuns.kind, 'regular'),
        inArray(payrollRuns.status, ['locked', 'paid']),
        gte(payrollRuns.periodFrom, taxYear.start),
        sql`${payrollRuns.periodFrom} <= ${taxYear.end}`,
        sql`${payrollRuns.periodFrom} < ${run.periodFrom}`,
        ...(options.legalEntityId ? [eq(payrollRuns.legalEntityId, options.legalEntityId)] : []),
      ),
    )
    .orderBy(asc(payrollRuns.periodFrom), asc(payrollRuns.payGroupId));
  for (const r of locked) {
    const narrowing = (await settingsOn(s, r.payGroupId, r.periodTo))?.narrowing ?? {};
    for (const f of await facts(r.periodTo))
      if (inGroup(f, r, narrowing)) {
        const list = out.get(f.personId)!.groupLockedPeriods;
        if (!list.includes(r.periodFrom)) list.push(r.periodFrom);
      }
  }

  // Calendar months employed in no pay group: the active groups with settings for the month's last
  // day (the groups a run could be created for) and their membership rule.
  const groups = await s.tx
    .select({ id: payrollPayGroups.id, legalEntityId: payrollPayGroups.legalEntityId })
    .from(payrollPayGroups)
    .where(
      and(
        eq(payrollPayGroups.orgId, s.actor.orgId),
        eq(payrollPayGroups.active, true),
        ...(options.legalEntityId
          ? [eq(payrollPayGroups.legalEntityId, options.legalEntityId)]
          : []),
      ),
    )
    .orderBy(asc(payrollPayGroups.id));
  const runMonth = monthOf(run.periodFrom);
  for (
    let m = monthOf(taxYear.start);
    m < runMonth && `${m}-01` <= taxYear.end;
    m = addMonths(m, 1)
  ) {
    const month = payPeriodOf(m);
    const span = { periodFrom: month.from, periodTo: month.to };
    const employed = (await facts(span.periodTo)).filter(
      (f) =>
        f.startDate <= span.periodTo &&
        (f.endDate === null || f.endDate >= span.periodFrom) &&
        (!options.legalEntityId || f.legalEntityId === options.legalEntityId),
    );
    if (employed.length === 0) continue;
    const covered = new Set<string>();
    for (const g of groups) {
      const version = await settingsOn(s, g.id, span.periodTo);
      if (!version) continue;
      for (const f of employed)
        if (inGroup(f, { ...span, legalEntityId: g.legalEntityId }, version.narrowing ?? {}))
          covered.add(f.personId);
    }
    for (const f of employed)
      if (!covered.has(f.personId)) {
        const list = out.get(f.personId)!.monthsWithoutPayGroup;
        if (!list.includes(m)) list.push(m);
      }
  }
  return out;
}

/** The tax-month facts as assembly arguments (nothing when there are none). */
export function taxMonthArgs(facts: TaxMonthFacts | undefined): {
  groupLockedPeriods?: string[];
  monthsWithoutPayGroup?: string[];
} {
  if (!facts) return {};
  return {
    ...(facts.groupLockedPeriods.length > 0
      ? { groupLockedPeriods: facts.groupLockedPeriods }
      : {}),
    ...(facts.monthsWithoutPayGroup.length > 0
      ? { monthsWithoutPayGroup: facts.monthsWithoutPayGroup }
      : {}),
  };
}

export async function loadEarlier(
  s: ScopedSession,
  run: Pick<RunRow, 'id' | 'periodFrom'>,
  personIds: readonly string[],
  /** Only this legal entity's runs (WP-39: a payment after exit counts its own employer's pay). */
  options: { legalEntityId?: string } = {},
): Promise<Map<string, EarlierRow[]>> {
  const out = new Map<string, EarlierRow[]>();
  if (personIds.length === 0) return out;
  const since = `${addMonths(monthOf(run.periodFrom), -36)}-01`;
  const rows = await s.tx
    .select({ row: payrollRunPeople, run: payrollRuns })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...personIds]),
        inArray(payrollRuns.status, ['locked', 'paid']),
        gte(payrollRuns.periodFrom, since),
        ...(options.legalEntityId ? [eq(payrollRuns.legalEntityId, options.legalEntityId)] : []),
      ),
    )
    .orderBy(asc(payrollRuns.periodFrom), asc(payrollRuns.lockedAt));
  for (const { row, run: r } of rows) {
    if (row.mode === 'release' || !row.inputEnc || !row.resultEnc || r.id === run.id) continue;
    if (row.state === 'excluded') continue;
    const input = fromJson<PeriodInput>(await unseal(s, SEAL.input, row.inputEnc));
    const result = fromJson<EmployeeResult>(await unseal(s, SEAL.result, row.resultEnc));
    const extras = row.extrasEnc
      ? fromJson<RowExtras>(await unseal(s, SEAL.extras, row.extrasEnc))
      : null;
    const list = out.get(row.personId) ?? [];
    list.push({
      rowId: row.id,
      runId: r.id,
      legalEntityId: r.legalEntityId,
      kind: r.kind as EarlierRow['kind'],
      mode: row.mode as EarlierRow['mode'],
      lockedAt: r.lockedAt?.toISOString() ?? '',
      input,
      result,
      reversalsApplied: extras?.reversalsApplied ?? [],
    });
    out.set(row.personId, list);
  }
  return out;
}

/** A keyed hash of a value (a fingerprint that reveals nothing about the amounts in it). */
export function keyedHash(orgId: string, value: unknown): string {
  return getFieldCipher().blindIndex(toJson(value), { orgId, kind: 'salary' });
}

export async function loadRun(s: ScopedSession, runId: string): Promise<RunRow> {
  const [run] = await s.tx
    .select()
    .from(payrollRuns)
    .where(and(eq(payrollRuns.orgId, s.actor.orgId), eq(payrollRuns.id, runId)));
  if (!run) throw new NotFoundError();
  return run;
}

export async function entityOf(s: ScopedSession, legalEntityId: string) {
  const [row] = await s.tx
    .select({ id: legalEntities.id, code: legalEntities.code, name: legalEntities.legalName })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.id, legalEntityId)));
  return row ?? null;
}

export type { Database };
export { textToMilli };

/** Earlier rows by id (the history a run's input refers to), decoded. They are immutable, so this is always what the run used. */
export async function loadEarlierByIds(
  s: ScopedSession,
  ids: readonly string[],
): Promise<Map<string, EarlierRow>> {
  const out = new Map<string, EarlierRow>();
  if (ids.length === 0) return out;
  const rows = await s.tx
    .select({ row: payrollRunPeople, run: payrollRuns })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.id, [...new Set(ids)]),
      ),
    );
  for (const { row, run } of rows) {
    if (!row.inputEnc || !row.resultEnc) continue;
    const extras = row.extrasEnc
      ? fromJson<RowExtras>(await unseal(s, SEAL.extras, row.extrasEnc))
      : null;
    out.set(row.id, {
      rowId: row.id,
      runId: run.id,
      legalEntityId: run.legalEntityId,
      kind: run.kind as EarlierRow['kind'],
      mode: row.mode as EarlierRow['mode'],
      lockedAt: run.lockedAt?.toISOString() ?? '',
      input: fromJson<PeriodInput>(await unseal(s, SEAL.input, row.inputEnc)),
      result: fromJson<EmployeeResult>(await unseal(s, SEAL.result, row.resultEnc)),
      reversalsApplied: extras?.reversalsApplied ?? [],
    });
  }
  return out;
}
