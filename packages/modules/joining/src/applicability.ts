import { z } from 'zod';

/*
 * When a task template, a policy or a plan applies (ONB-08, ONB-10): conditions over the facts of the
 * joining, in the style of onboarding's checklist. Nothing about grade, entity, kind of posting or
 * department is written into code: each template carries its own list of conditions, all of which
 * must hold. A fact nobody knows makes the answer "unknown", and unknown does not add anything.
 */

export const FACTS = [
  'gradeRank',
  'gradeCode',
  'legalEntityId',
  'departmentId',
  'stateCode',
  /** `head_office`, `branch` or `project_site`: where the seat is posted. */
  'locationKind',
  /** `office` or `site`, from the location kind. */
  'postingKind',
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

/** All conditions must hold. A condition on a fact nobody knows makes the answer `unknown`. */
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

export const appliesTo = (conditions: unknown, facts: Facts): boolean =>
  applicability(parseConditions(conditions), facts) === 'applies';
