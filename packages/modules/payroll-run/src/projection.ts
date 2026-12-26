import { and, asc, eq, gte, inArray, lte, ne } from '@solarhr/db/orm';
import { payrollPayGroups, payrollRunPeople, payrollRuns } from '@solarhr/db';
import { NotFoundError, type ScopedSession } from '@solarhr/core';
import { computeEmployee, salaryTaxCalculator, type TaxSheet } from '@solarhr/payroll';
import { require_, today } from './context';
import {
  compensationOf,
  loadEarlier,
  loadEnv,
  openingArgs,
  loadMembers,
  taxFactsOf,
  taxMonthArgs,
  taxMonthFactsOf,
  type DeclarationReader,
  type RunEnv,
  type RunRow,
} from './gather';
import { settingsOn } from './groups';
import { appliedRegime, openingMonthsOf, openingStandings } from './opening-facts';
import { payrollRunPermissions as p } from './permissions';
import { readPolicy } from './policy';
import {
  addMonths,
  assembleInput,
  monthOf,
  payDateFor,
  payDateRuleOf,
  payPeriodOf,
  salarySlice,
  type EarlierRow,
} from './pure';

/*
 * The tax of one person for one tax year, month by month, as the engine will compute it: the months
 * already locked as they were deducted, the rest computed one after another (each taken as paid
 * before the next, so the engine spreads what is still due over the months left, and recovers it
 * after a proof cut-off). Every figure is the engine's: no calculation of tax is done here. The
 * projected months are full months with no one-off payments and no loss of pay. Nothing is stored.
 */

const NO_RUN = '00000000-0000-4000-8000-000000000000';

export interface ProjectedMonth {
  /** YYYY-MM of the pay period. */
  month: string;
  payDate: string;
  /** Tax deducted (actual) or to be deducted, paise. */
  tds: bigint;
  actual: boolean;
  /** Only verified amounts count in this month. */
  proofsOnly: boolean;
}

export interface TaxProjection {
  months: ProjectedMonth[];
  /** The engine's sheet of the first month still to be paid (else of the last paid one). */
  sheet: TaxSheet | null;
  /** Why no month could be computed (the run's own problem codes). */
  problems: string[];
  /**
   * Months of this year paid before this product have not been brought in (or may not be read by
   * the signed-in user): the figures leave them out.
   */
  earlierMissing?: boolean;
  /**
   * Earlier months with rent declared and no pay on record. Above zero, the pay run blocks the
   * person, and the figures here leave those months' pay and rent out.
   */
  rentMonthsWithoutPay: number;
}

export interface ProjectionInput {
  personId: string;
  payGroupId: string;
  taxYear: { start: string; end: string };
  /** Replaces the registered declaration source. */
  declaredBy?: DeclarationReader;
}

/** The pay group that pays a person in the month of a date, or null. */
export async function payGroupOfPerson(
  s: ScopedSession,
  input: { personId: string; date: string },
): Promise<string | null> {
  require_(s, p['payroll.result.read']);
  const groups = await s.tx
    .select({ id: payrollPayGroups.id, legalEntityId: payrollPayGroups.legalEntityId })
    .from(payrollPayGroups)
    .where(eq(payrollPayGroups.orgId, s.actor.orgId))
    .orderBy(asc(payrollPayGroups.createdAt));
  const period = payPeriodOf(monthOf(input.date));
  for (const group of groups) {
    const members = await loadMembers(s, {
      legalEntityId: group.legalEntityId,
      payGroupId: group.id,
      periodFrom: period.from,
      periodTo: period.to,
    });
    if (members.some((m) => m.personId === input.personId)) return group.id;
  }
  return null;
}

/** Of these people, those whose tax a locked or paid run paying between the dates has computed. */
export async function hasTaxDeducted(
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
): Promise<Set<string>> {
  if (input.personIds.length === 0) return new Set();
  const rows = await s.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...input.personIds]),
        inArray(payrollRuns.status, ['locked', 'paid']),
        gte(payrollRuns.payDate, input.from),
        lte(payrollRuns.payDate, input.to),
        ne(payrollRunPeople.state, 'excluded'),
        ne(payrollRunPeople.mode, 'release'),
      ),
    );
  return new Set(rows.map((r) => r.personId));
}

/** Needs `payroll.result.read` (it decrypts pay); the caller checks its own right to the person. */
export async function projectTaxYear(
  s: ScopedSession,
  input: ProjectionInput,
): Promise<TaxProjection> {
  require_(s, p['payroll.result.read']);
  const [group] = await s.tx
    .select()
    .from(payrollPayGroups)
    .where(
      and(eq(payrollPayGroups.orgId, s.actor.orgId), eq(payrollPayGroups.id, input.payGroupId)),
    );
  if (!group) throw new NotFoundError();
  const { start, end } = input.taxYear;

  // The pay months whose pay date falls in the tax year (payment date decides the year).
  const slots: { month: string; payDate: string; run: RunRow }[] = [];
  for (let month = addMonths(monthOf(start), -2); month <= monthOf(end);) {
    const period = payPeriodOf(month);
    const version = await settingsOn(s, group.id, period.to);
    if (version) {
      const payDate = payDateFor(payDateRuleOf(version), period);
      if (payDate >= start && payDate <= end)
        slots.push({
          month,
          payDate,
          run: {
            id: NO_RUN,
            orgId: s.actor.orgId,
            payGroupId: group.id,
            legalEntityId: group.legalEntityId,
            kind: 'regular',
            label: null,
            periodFrom: period.from,
            periodTo: period.to,
            payDate,
            status: 'draft',
            attendancePeriodId: null,
          } as unknown as RunRow,
        });
    }
    month = addMonths(month, 1);
  }
  if (slots.length === 0)
    return { months: [], sheet: null, problems: ['NO_PAY_MONTHS'], rentMonthsWithoutPay: 0 };

  const earlier: EarlierRow[] = [
    ...((
      await loadEarlier(s, { id: NO_RUN, periodFrom: slots[0]!.run.periodFrom }, [input.personId])
    ).get(input.personId) ?? []),
  ];
  const months: ProjectedMonth[] = [];
  let lastSheet: TaxSheet | null = null;
  const paid = new Set<string>();
  for (const row of earlier) {
    const payDate = row.input.period.payDate;
    if (row.mode === 'release' || payDate < start || payDate > end) continue;
    const month = monthOf(row.input.period.from);
    const tds = row.result.lines
      .filter((l) => l.code === 'tds')
      .reduce((sum, l) => sum + l.amount, 0n);
    lastSheet = row.result.taxSheet ?? lastSheet;
    const had = months.find((m) => m.month === month);
    if (had) had.tds += tds;
    else
      months.push({
        month,
        payDate,
        tds,
        actual: true,
        proofsOnly: row.result.taxSheet?.proofsOnly ?? false,
      });
    if (row.mode === 'full') paid.add(month);
  }

  // As a run sees the earlier months: those the pay group locked without the person (nil pay) and
  // those in no pay group. A locked month is never projected as one still to be paid.
  const taxMonths = (
    await taxMonthFactsOf(s, slots[slots.length - 1]!.run, input.taxYear, [input.personId])
  ).get(input.personId);
  const closed = new Set(taxMonths?.groupLockedPeriods);

  // Still to be paid: the months after the last one paid here, else from the current month on
  // (months before this system's first run were not paid by it and will not be).
  const lastPaid = [...paid].sort().at(-1);
  const current = monthOf(await today(s));
  const firstOpen = lastPaid ? addMonths(lastPaid, 1) : current;

  // Who is paid in which months, then the pay itself once for the whole span.
  const todo: {
    slot: (typeof slots)[number];
    member: Awaited<ReturnType<typeof loadMembers>>[number];
  }[] = [];
  for (const slot of slots) {
    if (slot.month < firstOpen || closed.has(slot.run.periodFrom)) continue;
    const member = (await loadMembers(s, slot.run)).find((m) => m.personId === input.personId);
    if (member) todo.push({ slot, member });
  }
  if (todo.length === 0) {
    months.sort((a, b) => (a.month < b.month ? -1 : 1));
    return { months, sheet: lastSheet, problems: [], rentMonthsWithoutPay: 0 };
  }
  const first = todo[0]!;
  const last = todo[todo.length - 1]!;
  const from = earlier.reduce(
    (min, r) => (r.input.period.from < min ? r.input.period.from : min),
    first.slot.run.periodFrom,
  );
  const comp = await compensationOf(s, last.slot.run, last.member.employmentId, { from });
  if (comp.problems.length > 0 || !comp.statutory)
    return { months, sheet: lastSheet, problems: [...comp.problems], rentMonthsWithoutPay: 0 };

  const base: RunEnv = await loadEnv(s, first.slot.run, { withSnapshot: false });
  // The months paid before this product paid them, as a run would count them. This is a what-if:
  // where they are not in yet it says so and works without them (the run itself would not).
  const standing = (
    await openingStandings(s, {
      personIds: [input.personId],
      taxYear: base.taxYear,
      runMonth: first.slot.month,
    })
  ).get(input.personId);
  const earlierMissing =
    !!standing && (standing.withheld || standing.standing.state !== 'complete');
  const before = standing && !standing.withheld ? await openingMonthsOf(s, standing) : [];
  let firstSheet: TaxSheet | null = null;
  let rentMonthsWithoutPay = 0;
  for (const { slot, member } of todo) {
    const env: RunEnv = { ...base, policy: readPolicy(base.book, slot.payDate) };
    const tax = await taxFactsOf(s, env, member, slot.run, {
      declaredBy: input.declaredBy,
      openingRegime: appliedRegime(before),
    });
    const { run } = slot;
    const assembled = assembleInput({
      mode: 'full',
      period: { from: run.periodFrom, to: run.periodTo, payDate: run.payDate },
      employeeId: member.employmentId,
      joiningDate: member.joiningDate,
      exitDate: member.exitDate,
      scope: comp.scope,
      salary: salarySlice(comp.salary, { from: run.periodFrom, to: run.periodTo }),
      salaryRange: comp.salary.filter((v) => v.effectiveFrom <= run.periodTo),
      statutory: comp.statutory,
      time: null,
      policy: env.policy.policy,
      tax,
      taxYear: env.taxYear,
      esiPeriodNumber: env.esiPeriodNumber,
      earlier,
      opening: openingArgs(env, before),
      legalEntityId: run.legalEntityId,
      ...taxMonthArgs(taxMonths),
      oneOffEarnings: [],
      deductions: [],
      skipMonthlyLevies: false,
    });
    const result = computeEmployee(env.book, assembled.input, {
      taxCalculator: salaryTaxCalculator,
    });
    const sheet = result.taxSheet ?? null;
    if (!sheet)
      return {
        months,
        sheet: lastSheet,
        problems: result.issues.filter((i) => i.severity === 'blocking').map((i) => i.code),
        rentMonthsWithoutPay,
      };
    // A blocked month still has a sheet: what blocks it is said, never left inside the figures.
    // Two causes, one count: months not yet paid by this system, and months in no pay group.
    const blocking = (code: string) =>
      result.issues.find((i) => i.code === code && i.severity === 'blocking')?.params;
    const unpaid = Number(blocking('TAX_HISTORY_INCOMPLETE')?.['rentMonths'] ?? 0);
    const noGroup = blocking('TAX_NO_PAY_GROUP')?.['months']?.split(',').length ?? 0;
    rentMonthsWithoutPay = Math.max(rentMonthsWithoutPay, unpaid + noGroup);
    firstSheet ??= sheet;
    months.push({
      month: slot.month,
      payDate: slot.payDate,
      // What is deducted: less than the month's computed tax where net pay cannot cover it.
      tds: sheet.monthRecord.tds,
      actual: false,
      proofsOnly: sheet.proofsOnly,
    });
    earlier.push({
      rowId: `projected:${slot.month}`,
      runId: NO_RUN,
      kind: 'regular',
      mode: 'full',
      lockedAt: `${slot.payDate}T00:00:00.000Z`,
      input: assembled.input,
      result,
      reversalsApplied: [],
    });
  }
  months.sort((a, b) => (a.month < b.month ? -1 : 1));
  return { months, sheet: firstSheet, problems: [], rentMonthsWithoutPay, earlierMissing };
}
