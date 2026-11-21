import { z } from 'zod';

/*
 * Applicability of a checklist item or section (ONB-02). A checklist is data: each item carries a list of
 * conditions over the facts of the case, and nothing about grade, entity, state, kind of posting,
 * experience, joining date or ESI is written into code. A fact that is not known yet (the candidate
 * has not said whether this is their first job) makes the item "unknown": it is not added until it is.
 */

export const FACTS = [
  'gradeRank',
  'gradeCode',
  'legalEntityId',
  'stateCode',
  /** `head_office`, `branch` or `project_site`: where the seat is posted. */
  'locationKind',
  /** `office` or `site`, from the location kind. */
  'postingKind',
  'firstJob',
  'joinsMidYear',
  'esiApplies',
] as const;
export type FactKey = (typeof FACTS)[number];

export type FactValue = string | number | boolean | null | undefined;
export type Facts = Partial<Record<FactKey, FactValue>>;

export const OPS = ['eq', 'neq', 'in', 'not_in', 'gte', 'lte'] as const;

export const conditionSchema = z.strictObject({
  fact: z.enum(FACTS),
  op: z.enum(OPS),
  value: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.union([z.string(), z.number()])).max(50),
  ]),
});
export type Condition = z.infer<typeof conditionSchema>;

export function parseConditions(raw: unknown): Condition[] {
  const parsed = z
    .array(conditionSchema)
    .max(12)
    .safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

export type Applicability = 'applies' | 'not' | 'unknown';

function holds(condition: Condition, actual: FactValue): boolean {
  const { op, value } = condition;
  switch (op) {
    case 'eq':
      return actual === value;
    case 'neq':
      return actual !== value;
    case 'in':
      return Array.isArray(value) && value.includes(actual as string | number);
    case 'not_in':
      return Array.isArray(value) && !value.includes(actual as string | number);
    case 'gte':
      return typeof actual === 'number' && typeof value === 'number' && actual >= value;
    case 'lte':
      return typeof actual === 'number' && typeof value === 'number' && actual <= value;
  }
}

/** All conditions must hold. A condition on a fact nobody knows yet makes the answer `unknown`. */
export function applicability(conditions: readonly Condition[], facts: Facts): Applicability {
  let unknown = false;
  for (const condition of conditions) {
    const actual = facts[condition.fact];
    if (actual === undefined || actual === null) {
      unknown = true;
      continue;
    }
    if (!holds(condition, actual)) return 'not';
  }
  return unknown ? 'unknown' : 'applies';
}

/** The posting kind a location kind belongs to: a project site is a site, everything else an office. */
export function postingKindOf(locationKind: string | null | undefined): 'office' | 'site' | null {
  if (!locationKind) return null;
  return locationKind === 'project_site' ? 'site' : 'office';
}

/**
 * Whether a person joining on `joiningDate` joins part-way through a financial year: any day other
 * than the first day of the year's first month (a setting).
 */
export function joinsMidYear(joiningDate: string, fyStartMonth: number): boolean {
  const [, month, day] = joiningDate.split('-').map(Number) as [number, number, number];
  return !(month === fyStartMonth && day === 1);
}

/**
 * Whether ESI applies to the offered pay, from the engine's own breakdown of that pay: the lines
 * the `esi` rule pack produced. Coverage is the pack's decision, never a ceiling written here.
 */
export function esiAppliesFromLines(lines: readonly { code: string; amount: string }[]): boolean {
  return lines.some((l) => /^esi\./.test(l.code) && BigInt(l.amount) > 0n);
}
