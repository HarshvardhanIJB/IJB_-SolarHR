import { ConflictError } from '@solarhr/core';

/*
 * A row that releases held pay is always paid in its run (WP-37 reviews 7 and 8). The database
 * holds it (`payroll_rp_release_included_ck` in migration 0029: `releases_row_id` set only on an
 * `included` row); every writer refuses first with its own words. A racing writer that read the row
 * before another committed still meets the constraint: that error is turned into a refusal here,
 * never shown raw.
 */

export const RELEASE_INCLUDED_CONSTRAINT = 'payroll_rp_release_included_ck';

/** Whether an error (or the database error it wraps) is the release-on-included-row constraint. */
export function isReleaseConstraint(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth += 1) {
    const { code, constraint } = e as { code?: unknown; constraint?: unknown };
    if (code === '23514' && constraint === RELEASE_INCLUDED_CONSTRAINT) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** Runs a write; the constraint, met by a race, becomes a clean refusal. */
export async function guardRelease<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isReleaseConstraint(error))
      throw Object.assign(new ConflictError('errors.payrollRun.releaseChanged'), { cause: error });
    throw error;
  }
}

/** The rows a run pays a release with: one definition for the lock, the paid hook and the checks. */
export function paidReleases(
  rows: readonly { state: string; releasesRowId: string | null }[],
): string[] {
  return rows
    .filter((r) => r.state === 'included' && r.releasesRowId !== null)
    .map((r) => r.releasesRowId!);
}
