import { z } from 'zod';

/*
 * Request facts and step conditions. Conditions compare a fact with a value stored in the
 * workflow definition (never in code), or with a value from a registered source (`valueFrom`),
 * which is the hook a later package uses to read limits from @solarhr/rules by effective date.
 *
 * Fail-safe: when a condition cannot be decided (fact missing, source missing, types that do not
 * compare) the step APPLIES. A gap in data can only add an approval, never remove one.
 */

export type FactValue = string | number | boolean | bigint | null;

/** Well-known facts (all optional) plus anything a module adds. Money is bigint paise. */
export interface ApprovalFacts {
  amountPaise?: bigint | null;
  grade?: string | null;
  departmentId?: string | null;
  legalEntityId?: string | null;
  /** Whom the record is about (user id today; person/employment id later). */
  subjectId?: string | null;
  [fact: string]: FactValue | undefined;
}

type Json = string | number | boolean | null | { $bigint: string };

/** JSON form of facts: bigint values become `{ "$bigint": "…" }`. */
export function encodeFacts(facts: ApprovalFacts): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(facts)) {
    if (value === undefined) continue;
    out[key] = typeof value === 'bigint' ? { $bigint: value.toString() } : value;
  }
  return out;
}

export function decodeFacts(stored: unknown): ApprovalFacts {
  const out: ApprovalFacts = {};
  if (!stored || typeof stored !== 'object') return out;
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    if (value && typeof value === 'object' && '$bigint' in value) {
      out[key] = BigInt(String((value as { $bigint: unknown }).$bigint));
    } else if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[key] = value;
    }
  }
  return out;
}

const scalar = z.union([z.string(), z.number(), z.boolean()]);
export type ConditionScalar = z.infer<typeof scalar>;

export const conditionOperators = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in'] as const;
export type ConditionOperator = (typeof conditionOperators)[number];

export const conditionSchema = z
  .object({
    fact: z.string().min(1).max(64),
    op: z.enum(conditionOperators),
    /** Literal value; bigint facts (paise) are compared with a decimal string such as "5000000". */
    value: z.union([scalar, z.array(scalar)]).optional(),
    /** Value from a registered source, e.g. `{ source: 'rules', key: 'expenses.director_limit' }`. */
    valueFrom: z.object({ source: z.string().min(1), key: z.string().min(1) }).optional(),
  })
  .refine((c) => (c.value === undefined) !== (c.valueFrom === undefined), {
    message: 'Give exactly one of value or valueFrom',
  });
export type StepCondition = z.infer<typeof conditionSchema>;
export const conditionsSchema = z.array(conditionSchema).max(20);

export type ConditionResult = boolean | 'unknown';

function toComparable(
  fact: FactValue,
  value: ConditionScalar,
): [bigint, bigint] | [number, number] | [string, string] | [boolean, boolean] | null {
  if (typeof fact === 'bigint') {
    const text = String(value).trim();
    return /^-?\d+$/.test(text) ? [fact, BigInt(text)] : null;
  }
  if (typeof fact === 'number') {
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) ? [fact, number] : null;
  }
  if (typeof fact === 'boolean') {
    if (typeof value === 'boolean') return [fact, value];
    return value === 'true' || value === 'false' ? [fact, value === 'true'] : null;
  }
  if (typeof fact === 'string') return [fact, String(value)];
  return null;
}

function equals(fact: FactValue, value: ConditionScalar): boolean | 'unknown' {
  const pair = toComparable(fact, value);
  return pair ? pair[0] === pair[1] : 'unknown';
}

/** Evaluates one condition against a fact and the resolved comparison value. */
export function evaluateCondition(
  condition: Pick<StepCondition, 'op'>,
  fact: FactValue | undefined,
  value: ConditionScalar | ConditionScalar[] | undefined,
): ConditionResult {
  if (fact === undefined || fact === null || value === undefined) return 'unknown';
  const { op } = condition;
  if (op === 'in' || op === 'not_in') {
    if (!Array.isArray(value)) return 'unknown';
    const results = value.map((item) => equals(fact, item));
    if (results.includes(true)) return op === 'in';
    if (results.includes('unknown')) return 'unknown';
    return op === 'not_in';
  }
  if (Array.isArray(value)) return 'unknown';
  if (op === 'eq' || op === 'neq') {
    const result = equals(fact, value);
    return result === 'unknown' ? result : op === 'eq' ? result : !result;
  }
  const pair = toComparable(fact, value);
  // Ordering is only defined for numbers and money; grades and codes use `in` lists.
  if (!pair || typeof pair[0] === 'string' || typeof pair[0] === 'boolean') return 'unknown';
  const [left, right] = pair as [bigint, bigint] | [number, number];
  switch (op) {
    case 'gt':
      return left > right;
    case 'gte':
      return left >= right;
    case 'lt':
      return left < right;
    case 'lte':
      return left <= right;
  }
}

/** Looks up a `valueFrom` reference. Return undefined when the value is not known. */
export type ConditionValueSource = (input: {
  key: string;
  orgId: string;
  facts: ApprovalFacts;
  at: Date;
}) => Promise<ConditionScalar | ConditionScalar[] | undefined>;

const valueSources = new Map<string, ConditionValueSource>();

/**
 * Registers a source for `valueFrom` conditions. Example (a later package):
 *   registerConditionValueSource('rules', async ({ key, at }) => getRuleValue(key, at));
 */
export function registerConditionValueSource(name: string, source: ConditionValueSource): void {
  valueSources.set(name, source);
}

export function resetConditionValueSources(): void {
  valueSources.clear();
}

/** True when the step applies: every condition holds or cannot be decided. */
export async function stepApplies(
  conditions: readonly StepCondition[],
  facts: ApprovalFacts,
  context: { orgId: string; at: Date },
): Promise<boolean> {
  for (const condition of conditions) {
    let value = condition.value;
    if (condition.valueFrom) {
      const source = valueSources.get(condition.valueFrom.source);
      value = source
        ? await source({
            key: condition.valueFrom.key,
            orgId: context.orgId,
            facts,
            at: context.at,
          })
        : undefined;
    }
    if (evaluateCondition(condition, facts[condition.fact], value) === false) return false;
  }
  return true;
}
