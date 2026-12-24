import type { ParsedRow } from '@solarhr/core/excel';

/** Parsed rows as text, bigint-safe (money is bigint paise). */
export function encodeRows(rows: ParsedRow[]): string {
  return JSON.stringify(rows, (_key, value) =>
    typeof value === 'bigint' ? { $big: value.toString() } : value,
  );
}

export function decodeRows(text: string): ParsedRow[] {
  return JSON.parse(text, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const keys = Object.keys(value);
      if (keys.length === 1 && keys[0] === '$big') {
        return BigInt((value as { $big: string }).$big);
      }
    }
    return value;
  }) as ParsedRow[];
}

/** One person's monthly share of an annual amount, whole paise (the same rule on both sides of a comparison). */
export const monthlyPaise = (annual: bigint): bigint => annual / 12n;

/** The most advanced of several states of one step (committed beats waiting beats clean beats errors). */
export const STATE_RANK = {
  not_started: 0,
  dry_run_errors: 1,
  in_progress: 2,
  dry_run_clean: 3,
  awaiting_approval: 4,
  committed: 5,
  not_available: 0,
} as const;
