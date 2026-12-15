import { and, eq, isNotNull, type SQL } from '@solarhr/db/orm';
import { payrollRuns, type payrollRunPeople } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import type { RunRow } from './gather';
import { runsResource } from './resources';

/*
 * A row that releases held pay is always paid in its run (WP-37 reviews 7 and 8). The database
 * holds it (`payroll_rp_release_included_ck` in migration 0029: `releases_row_id` set only on an
 * `included` row); every writer refuses first with its own words. A racing writer that read the row
 * before another committed still meets the constraint: that error is turned into a refusal here,
 * never shown raw.
 *
 * A held row is released by one run at most (migration 0031: `payroll_rp_release_once_uq`, unique
 * on `releases_row_id`). Cancelling a run takes its releases off, so the hold can be chosen again.
 *
 * Lock order for everything that changes a run's people, releases, holds or exclusions, and for the
 * lock itself (payroll release races): the approval request (when the engine calls in) → the payroll
 * run row (`lockRunRow`, `FOR UPDATE`) → holds (by id) → the run's people rows (by id). The lock
 * itself takes, right after the run row, one transaction advisory lock per person of the run, in
 * person order (`holdAfterExitPeople`, WP-39: two runs paying the same person lock one after the
 * other; nothing else takes them), then settlements → bonus run people → bonus run (WP-37). Each
 * writer checks the run's status on the row it locked, never on an earlier read.
 */

export const RELEASE_INCLUDED_CONSTRAINT = 'payroll_rp_release_included_ck';
export const RELEASE_ONCE_INDEX = 'payroll_rp_release_once_uq';
export const RUN_PERSON_UNIQUE = 'payroll_run_people_uq';

/** The database error (or one it wraps) with this SQLSTATE and constraint name, if any. */
function constraintOf(error: unknown, sqlState: string, name: string): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth += 1) {
    const { code, constraint } = e as { code?: unknown; constraint?: unknown };
    if (code === sqlState && constraint === name) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** Whether an error (or the database error it wraps) is the release-on-included-row constraint. */
export function isReleaseConstraint(error: unknown): boolean {
  return constraintOf(error, '23514', RELEASE_INCLUDED_CONSTRAINT);
}

/** Whether an error is the one-release-per-held-row index, met by another run choosing it at once. */
export function isReleaseOnceConstraint(error: unknown): boolean {
  return constraintOf(error, '23505', RELEASE_ONCE_INDEX);
}

/** Whether an error is the one-row-per-person key of a run, met by another writer adding the person at once. */
export function isRunPersonConstraint(error: unknown): boolean {
  return constraintOf(error, '23505', RUN_PERSON_UNIQUE);
}

/** Runs a write; a constraint met by a race becomes a clean refusal that says to reload and retry. */
export async function guardRelease<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const refusal = isReleaseConstraint(error)
      ? 'errors.payrollRun.releaseChanged'
      : isReleaseOnceConstraint(error)
        ? 'errors.payrollRun.holdAlreadyChosen'
        : isRunPersonConstraint(error)
          ? 'errors.payrollRun.peopleChanged'
          : null;
    if (refusal) throw Object.assign(new ConflictError(refusal), { cause: error });
    throw error;
  }
}

/** Whether a row pays the release it carries: the one definition, for rows already read. */
export function paysRelease<T extends { state: string; releasesRowId: string | null }>(
  row: T,
): row is T & { releasesRowId: string } {
  return row.state === 'included' && row.releasesRowId !== null;
}

/** The rows a run pays a release with: one definition for the lock, the paid hooks, outputs and checks. */
export function paidReleases(
  rows: readonly { state: string; releasesRowId: string | null }[],
): string[] {
  return rows.filter(paysRelease).map((r) => r.releasesRowId);
}

/** The same definition as a query condition, for readers that filter in the database. */
export function paidReleaseWhere(table: {
  state: typeof payrollRunPeople.state;
  releasesRowId: typeof payrollRunPeople.releasesRowId;
}): SQL {
  return and(isNotNull(table.releasesRowId), eq(table.state, 'included'))!;
}

/**
 * Takes the run row's lock (`FOR UPDATE`) and returns the row as it is now. First in every writer of a
 * run's people, releases, holds or exclusions, and in the stage moves that read its compute state: a
 * writer that waited sees what the other committed (a run locked, sent, cancelled or computing). Scope
 * is checked first, so nobody locks a run they may not read.
 */
export async function lockRunRow(s: ScopedSession, runId: string): Promise<RunRow> {
  await s.get(runsResource, runId);
  const [row] = await s.tx
    .select()
    .from(payrollRuns)
    .where(and(eq(payrollRuns.orgId, s.actor.orgId), eq(payrollRuns.id, runId)))
    .for('update');
  return row!;
}
