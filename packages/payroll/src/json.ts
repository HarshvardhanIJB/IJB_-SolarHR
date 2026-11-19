/**
 * Canonical, bigint-safe JSON for payroll inputs and results. Object keys are sorted and
 * undefined members dropped, so the same data always gives the same bytes; a bigint is written
 * as `{"$bigint": "123"}` and read back as a bigint.
 */

const TAG = '$bigint';

function encode(value: unknown): unknown {
  if (typeof value === 'bigint') return { [TAG]: value.toString() };
  if (Array.isArray(value)) return value.map(encode);
  if (value !== null && typeof value === 'object') {
    if (value instanceof Map) throw new TypeError('Maps are not serialisable; use plain objects.');
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = encode(v);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new TypeError('Only safe integers may be serialised as numbers.');
  }
  return value;
}

export function toJson(value: unknown): string {
  return JSON.stringify(encode(value));
}

export function fromJson<T = unknown>(text: string): T {
  return JSON.parse(text, (_key, v: unknown) => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const keys = Object.keys(v);
      const tagged = (v as Record<string, unknown>)[TAG];
      if (keys.length === 1 && typeof tagged === 'string' && /^-?\d+$/.test(tagged)) {
        return BigInt(tagged);
      }
    }
    return v;
  }) as T;
}
