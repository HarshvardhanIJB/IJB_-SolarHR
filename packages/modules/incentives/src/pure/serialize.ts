/*
 * JSON for what a cycle stores (terms, people, inputs): bigint survives as `{"$bigint":"123"}`, so a
 * stored cycle can be computed again to the paisa.
 */

export function toJson<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) =>
      typeof v === 'bigint' ? { $bigint: v.toString() } : v,
    ),
  ) as unknown;
}

export function fromJson<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value), (_key, v: unknown) => {
    if (v !== null && typeof v === 'object' && '$bigint' in v)
      return BigInt((v as { $bigint: string }).$bigint);
    return v;
  }) as T;
}
