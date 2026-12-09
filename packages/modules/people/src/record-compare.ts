import { createHash } from 'node:crypto';

/*
 * Two small rules of record change requests: whether what is on record is still what it was when a
 * change was asked, and which part of the record a request is about (one waits per part).
 */

/** The same value however its keys are ordered; a missing key and a null are the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, v]) => v !== null && v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value ?? null);
}

export const sameRecord = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/**
 * A new list entry is its own part: two different family members can both wait, the same one asked
 * twice cannot.
 */
export function fieldKeyOf(section: string, payload: Record<string, unknown>): string {
  if (section === 'details' || section === 'bank') return section;
  if (section === 'address' || section === 'identifier')
    return `${section}:${String(payload.kind)}`;
  if (section === 'nomination') return `${section}:${String(payload.nominationType)}`;
  const id = (payload.remove ?? payload.id) as string | undefined;
  if (id) return `${section}:${id}`;
  const digest = createHash('sha256').update(canonical(payload).toLowerCase()).digest('hex');
  return `${section}:new:${digest}`;
}
