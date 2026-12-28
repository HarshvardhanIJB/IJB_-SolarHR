import { and, asc, eq, gte, inArray, lte, ne } from '@solarhr/db/orm';
import { openingPayRecords, payrollRunPeople, payrollRuns } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { addMonths, employedMonths, type EntitySpan } from '@solarhr/module-payroll-run';
import type { TaxYear } from './context';

/*
 * What makes a month impossible to bring over, shared by the dry run, the statements and the
 * approval (which checks again: a run may have been locked in between).
 */

/** First month each person was paid in full by a locked run, per legal entity. */
export async function firstLockedMonths(
  s: ScopedSession,
  personIds: readonly string[],
  taxYear: TaxYear,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (personIds.length === 0) return out;
  const rows = await s.tx
    .select({
      personId: payrollRunPeople.personId,
      legalEntityId: payrollRuns.legalEntityId,
      periodFrom: payrollRuns.periodFrom,
    })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...personIds]),
        inArray(payrollRuns.status, ['locked', 'paid']),
        ne(payrollRunPeople.state, 'excluded'),
        // A one-off beside the salary is not the month's pay.
        eq(payrollRunPeople.mode, 'full'),
        eq(payrollRunPeople.resultStatus, 'ok'),
        gte(payrollRuns.periodFrom, taxYear.start),
        lte(payrollRuns.periodFrom, taxYear.end),
      ),
    );
  for (const r of rows) {
    const key = `${r.personId}:${r.legalEntityId}`;
    const month = r.periodFrom.slice(0, 7);
    const had = out.get(key);
    if (had === undefined || month < had) out.set(key, month);
  }
  return out;
}

export interface ApprovedRecord {
  personId: string;
  legalEntityId: string;
  kind: 'figures' | 'no_earlier_pay';
  months: string[];
  dataEnc: string | null;
}

/** The approved version in force per person and legal entity (`personId:legalEntityId`). */
export async function approvedVersions(
  s: ScopedSession,
  personIds: readonly string[],
  taxYear: string,
): Promise<Map<string, ApprovedRecord>> {
  const out = new Map<string, ApprovedRecord>();
  if (personIds.length === 0) return out;
  const rows = await s.tx
    .select()
    .from(openingPayRecords)
    .where(
      and(
        eq(openingPayRecords.orgId, s.actor.orgId),
        eq(openingPayRecords.taxYear, taxYear),
        eq(openingPayRecords.status, 'approved'),
        inArray(openingPayRecords.personId, [...personIds]),
      ),
    )
    .orderBy(asc(openingPayRecords.versionNo));
  for (const r of rows) out.set(`${r.personId}:${r.legalEntityId}`, r);
  return out;
}

/** The entities that employed a person in a month. */
export function entitiesIn(spans: readonly EntitySpan[], month: string): string[] {
  return employedMonths(spans, `${month}-01`, addMonths(month, 1)).map((e) => e.legalEntityId);
}

export interface MonthProblem {
  code: 'future' | 'year' | 'notEmployed' | 'locked';
  month: string;
}

/** Why a month of a person in a legal entity cannot be brought over; null when it can. */
export function monthProblem(args: {
  month: string;
  legalEntityId: string;
  currentMonth: string;
  taxYear: TaxYear;
  spans: readonly EntitySpan[];
  firstLocked: string | undefined;
}): MonthProblem['code'] | null {
  const { month } = args;
  if (month >= args.currentMonth) return 'future';
  if (month < args.taxYear.start.slice(0, 7) || month > args.taxYear.end.slice(0, 7)) return 'year';
  if (!entitiesIn(args.spans, month).includes(args.legalEntityId)) return 'notEmployed';
  if (args.firstLocked !== undefined && month >= args.firstLocked) return 'locked';
  return null;
}

export const PROBLEM_TEXT: Record<MonthProblem['code'], string> = {
  future: 'Only months before the current month can be brought in.',
  year: 'This month is not in the current tax year.',
  notEmployed: 'This person was not employed by this legal entity in this month.',
  locked:
    'This product has already paid this person for this month or an earlier one (a locked run), so it cannot be brought in.',
};

export const monthName = (month: string): string =>
  new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
