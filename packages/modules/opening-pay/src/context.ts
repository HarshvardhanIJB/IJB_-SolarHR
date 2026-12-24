import { and, eq, inArray } from '@solarhr/db/orm';
import { employmentDetails, employments, people, users } from '@solarhr/db';
import {
  AccessDeniedError,
  ScopedSession,
  getFieldCipher,
  hasPermission,
  type Grant,
} from '@solarhr/core';
import { payrollRunToday, policyBook } from '@solarhr/module-payroll-run';
import { personCondition } from '@solarhr/module-people';
import { RulesError, type RuleBook } from '@solarhr/rules';
import { COUNTRY } from './constants';

/** The organisation's date (never the browser's, never UTC); the payroll clock, so tests can set it. */
export const today = (s: ScopedSession): Promise<string> => payrollRunToday(s);

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

/** The caller's own session plus only the grants one checked read needs (audit names the person). */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  const grant = (permission: string): Grant => ({
    permission,
    scopeType: 'all',
    scopeRef: null,
    departmentIds: [],
    roleKey: 'opening-pay',
  });
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...permissions.map(grant)] },
    getFieldCipher(),
  );
}

export interface TaxYear {
  label: string;
  start: string;
  end: string;
}

/** The income-tax pack's tax year in force on a date; null when no pack covers it. */
export function taxYearOn(book: RuleBook, date: string): TaxYear | null {
  try {
    const r = book.resolve('income_tax', { date, scope: { country: COUNTRY } });
    return {
      label: r.text('tax_year'),
      start: r.date('tax_year_start'),
      end: r.date('tax_year_end'),
    };
  } catch (error) {
    if (error instanceof RulesError && (error.code === 'NO_RULE' || error.code === 'NO_REGIME'))
      return null;
    throw error;
  }
}

/** Today, its month, and the tax year it falls in: what the screens and imports work on. */
export async function currentYear(
  s: ScopedSession,
): Promise<{ today: string; month: string; taxYear: TaxYear | null; book: RuleBook }> {
  const date = await today(s);
  const book = await policyBook(s);
  return { today: date, month: date.slice(0, 7), taxYear: taxYearOn(book, date), book };
}

export interface PersonLine {
  personId: string;
  fullName: string;
  userId: string | null;
  employeeCode: string | null;
}

/** The people in the caller's scope for a permission, by id (all, or the given ones). */
export async function peopleInScope(
  s: ScopedSession,
  permission: string,
  ids?: readonly string[],
): Promise<Map<string, PersonLine>> {
  const out = new Map<string, PersonLine>();
  if (ids && ids.length === 0) return out;
  const condition = await personCondition(s, permission);
  const rows = await s.tx
    .select({ id: people.id, fullName: people.fullName, userId: people.userId })
    .from(people)
    .where(ids ? and(condition, inArray(people.id, [...new Set(ids)])) : condition);
  if (rows.length === 0) return out;
  const codes = await s.tx
    .select({ personId: employments.personId, code: employmentDetails.employeeCode })
    .from(employments)
    .innerJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        inArray(
          employments.personId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const codeOf = new Map(codes.filter((c) => c.code).map((c) => [c.personId, c.code!]));
  for (const r of rows)
    out.set(r.id, {
      personId: r.id,
      fullName: r.fullName,
      userId: r.userId,
      employeeCode: codeOf.get(r.id) ?? null,
    });
  return out;
}

export async function userNames(
  s: ScopedSession,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, wanted)));
  return new Map(rows.map((r) => [r.id, r.name]));
}
