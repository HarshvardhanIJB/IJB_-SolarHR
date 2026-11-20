import { and, eq, sql } from '@solarhr/db/orm';
import { grades } from '@solarhr/db';
import {
  getFieldCipher,
  NotFoundError,
  ScopedSession,
  systemActor,
  AccessDeniedError,
  hasPermission,
} from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { evaluateLookup, type RuleBook, type Scope } from '@solarhr/rules';
import {
  ALLOWANCE_KEYS,
  CITY_TIER_DIMENSION,
  COUNTRY,
  GRADE_ALLOWANCES_PACK,
  GRADE_DIMENSION,
  GRADE_POLICY_PACK,
  PER_DAY_ALLOWANCES,
  SALARY_BAND_PACK,
  type AllowanceKey,
} from './packs';
import { compensationPermissions as p } from './permissions';

/*
 * Grade policy readers. Every number comes from the company-policy rule packs in force on the
 * date asked for (the rules studio is the only place they are edited). The pure functions take a
 * `RuleBook`; the `…For` wrappers load the organisation's book. Policy is not personal data, so a
 * caller needs no rules permission: the module reads the book as the system, after its own
 * permission check.
 */

export const policyScope = (grade?: string): Scope => ({
  country: COUNTRY,
  ...(grade ? { grade } : {}),
});

/** The organisation's rule book, read with the module's own authority (policy is not personal). */
export function policyBook(s: ScopedSession): Promise<RuleBook> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  return loadRuleBook(system);
}

export function requirePolicyRead(s: ScopedSession): void {
  if (
    !hasPermission(s.actor, p['compensation.policy.read']) &&
    !hasPermission(s.actor, p['compensation.structure.read']) &&
    !hasPermission(s.actor, p['compensation.pay.read'])
  )
    throw new AccessDeniedError();
}

// ------------------------------------------------------------------------------- pure readers

export interface SalaryBand {
  gradeCode: string;
  asOf: string;
  minPaise: bigint;
  maxPaise: bigint;
  /** Version ids read, for pins and "where does this number come from". */
  versionIds: readonly string[];
}

function lookupMoney(
  book: RuleBook,
  pack: string,
  field: string,
  asOf: string,
  keys: string[],
): { value: bigint; versionId: string } | null {
  try {
    const resolution = book.resolve(pack, { date: asOf, scope: policyScope() });
    const value = evaluateLookup(resolution.lookup(field), keys);
    return value.t === 'money' ? { value: value.v, versionId: resolution.versionId } : null;
  } catch {
    // No version in force for the date, or no row for the grade: there is no such band.
    return null;
  }
}

function lookupText(
  book: RuleBook,
  pack: string,
  field: string,
  asOf: string,
  keys: string[],
): { text: string; versionId: string } | null {
  try {
    const resolution = book.resolve(pack, { date: asOf, scope: policyScope() });
    const value = evaluateLookup(resolution.lookup(field), keys);
    if (value.t === 'text') return { text: value.v, versionId: resolution.versionId };
    if (value.t === 'number') {
      return {
        text: `${value.v.d === 1n ? value.v.n : Number(value.v.n) / Number(value.v.d)}`,
        versionId: resolution.versionId,
      };
    }
    if (value.t === 'money')
      return { text: value.v.toString(), versionId: resolution.versionId };
    return null;
  } catch {
    return null;
  }
}

/** The annual pay band of a grade on a date; null when no band is defined. */
export function salaryBand(book: RuleBook, gradeCode: string, asOf: string): SalaryBand | null {
  const min = lookupMoney(book, SALARY_BAND_PACK, 'band_min', asOf, [gradeCode]);
  const max = lookupMoney(book, SALARY_BAND_PACK, 'band_max', asOf, [gradeCode]);
  if (!min || !max) return null;
  return {
    gradeCode,
    asOf,
    minPaise: min.value,
    maxPaise: max.value,
    versionIds: [...new Set([min.versionId, max.versionId])],
  };
}

export type BandState = 'below' | 'within' | 'above';

export interface BandPosition {
  state: BandState;
  /**
   * Where the pay sits in the band in basis points: 0 = minimum, 10 000 = maximum. Outside the band
   * it is 0 (below) or 10 000 (above) and `state` says so.
   */
  basisPoints: number;
  /** Distance outside the band in paise (0 within the band). */
  outsideByPaise: bigint;
}

/** Where an annual amount sits in a band. Exact integer arithmetic, no floats. */
export function bandPosition(
  band: Pick<SalaryBand, 'minPaise' | 'maxPaise'>,
  annualPaise: bigint,
): BandPosition {
  if (annualPaise < band.minPaise)
    return { state: 'below', basisPoints: 0, outsideByPaise: band.minPaise - annualPaise };
  if (annualPaise > band.maxPaise)
    return { state: 'above', basisPoints: 10_000, outsideByPaise: annualPaise - band.maxPaise };
  const width = band.maxPaise - band.minPaise;
  const basisPoints = width === 0n ? 0 : Number(((annualPaise - band.minPaise) * 10_000n) / width);
  return { state: 'within', basisPoints, outsideByPaise: 0n };
}

export interface GradePolicy {
  gradeCode: string;
  asOf: string;
  band: SalaryBand | null;
  noticeDays: string | null;
  probationMonths: string | null;
  approvalLimitPaise: bigint | null;
  travelClass: string | null;
}

/** Notice, probation, limits and travel class of a grade on a date (null = not defined). */
export function gradePolicy(book: RuleBook, gradeCode: string, asOf: string): GradePolicy {
  const money = lookupMoney(book, GRADE_POLICY_PACK, 'approval_limit', asOf, [gradeCode]);
  return {
    gradeCode,
    asOf,
    band: salaryBand(book, gradeCode, asOf),
    noticeDays: lookupText(book, GRADE_POLICY_PACK, 'notice_days', asOf, [gradeCode])?.text ?? null,
    probationMonths:
      lookupText(book, GRADE_POLICY_PACK, 'probation_months', asOf, [gradeCode])?.text ?? null,
    approvalLimitPaise: money?.value ?? null,
    travelClass: lookupText(book, GRADE_POLICY_PACK, 'travel_class', asOf, [gradeCode])?.text ?? null,
  };
}

export interface Entitlement {
  key: AllowanceKey;
  /** Per month, or per day when `perDay`. */
  perDay: boolean;
  /** Monthly (or daily for the default tier) amount in paise; null when the grade has none defined. */
  paise: bigint | null;
  /** For per-day allowances: amount by city tier. */
  byTier?: Record<string, bigint>;
}

/**
 * Allowance entitlements of a grade on a date. `cityTiers` lists the tiers to resolve the daily
 * allowance for (taken from the pack's own rows when omitted).
 */
export function entitlements(
  book: RuleBook,
  gradeCode: string,
  asOf: string,
  cityTiers?: readonly string[],
): Entitlement[] {
  return ALLOWANCE_KEYS.map((key) => {
    if (PER_DAY_ALLOWANCES.includes(key)) {
      const byTier: Record<string, bigint> = {};
      for (const tier of cityTiers ?? tiersOf(book, asOf, key)) {
        const hit = lookupMoney(book, GRADE_ALLOWANCES_PACK, key, asOf, [gradeCode, tier]);
        if (hit) byTier[tier] = hit.value;
      }
      return { key, perDay: true, paise: null, byTier };
    }
    const hit = lookupMoney(book, GRADE_ALLOWANCES_PACK, key, asOf, [gradeCode]);
    return { key, perDay: false, paise: hit?.value ?? null };
  });
}

function tiersOf(book: RuleBook, asOf: string, field: string): string[] {
  try {
    const table = book
      .resolve(GRADE_ALLOWANCES_PACK, { date: asOf, scope: policyScope() })
      .lookup(field);
    const index = table.dimensions.indexOf(CITY_TIER_DIMENSION);
    return [...new Set(table.rows.map((r) => r.keys[index]!))];
  } catch {
    return [];
  }
}

// ------------------------------------------------------------------------ service wrappers

export interface GradeRow {
  id: string;
  code: string;
  label: string;
  rank: number;
}

export async function listGrades(s: ScopedSession): Promise<GradeRow[]> {
  const rows = await s.tx
    .select({ id: grades.id, code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(and(eq(grades.orgId, s.actor.orgId), eq(grades.active, true)))
    .orderBy(grades.rank);
  return rows;
}

export async function gradeById(s: ScopedSession, id: string): Promise<GradeRow> {
  const [row] = await s.tx
    .select({ id: grades.id, code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(and(eq(grades.orgId, s.actor.orgId), eq(grades.id, id)));
  if (!row) throw new NotFoundError();
  return row;
}

export async function gradeByCode(s: ScopedSession, code: string): Promise<GradeRow | null> {
  const [row] = await s.tx
    .select({ id: grades.id, code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(and(eq(grades.orgId, s.actor.orgId), sql`${grades.code} = ${code}`));
  return row ?? null;
}

/** `salaryBand` for a grade code, loading the book. Needs a compensation read permission. */
export async function salaryBandFor(
  s: ScopedSession,
  gradeCode: string,
  asOf: string,
): Promise<SalaryBand | null> {
  requirePolicyRead(s);
  return salaryBand(await policyBook(s), gradeCode, asOf);
}

export async function gradePolicyFor(
  s: ScopedSession,
  gradeCode: string,
  asOf: string,
): Promise<GradePolicy> {
  requirePolicyRead(s);
  return gradePolicy(await policyBook(s), gradeCode, asOf);
}

export async function entitlementsFor(
  s: ScopedSession,
  gradeCode: string,
  asOf: string,
): Promise<Entitlement[]> {
  requirePolicyRead(s);
  return entitlements(await policyBook(s), gradeCode, asOf);
}

export interface PolicyMatrixRow {
  grade: GradeRow;
  policy: GradePolicy;
  allowances: Entitlement[];
}

/** The whole matrix by grade as of a date, for the policy screen. */
export async function policyMatrix(s: ScopedSession, asOf: string): Promise<PolicyMatrixRow[]> {
  requirePolicyRead(s);
  const book = await policyBook(s);
  const all = await listGrades(s);
  return all.map((grade) => ({
    grade,
    policy: gradePolicy(book, grade.code, asOf),
    allowances: entitlements(book, grade.code, asOf),
  }));
}
