import { and, eq, inArray, isNull, ne, notInArray, or } from '@solarhr/db/orm';
import { bonusRunPeople, bonusRuns, payrollRunPeople, payrollRuns, settlements } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { bonusPayer, claimIsLive, claimStep, type ClaimRef } from './pure';
import { payerSettlements } from './service';

/*
 * Bonus claims (review 3 of WP-37). Each payable row of an approved bonus run carries at most one
 * claim: the payroll run person row that computed it with the bonus line (also when that pay is
 * held), or the settlement that was computed with it. A claim is taken under the row's lock at the
 * moment the commitment is made: a run computes the person, a settlement is computed. It ends when
 * the commitment ends: the settlement is cancelled or computed again without the row, the person is
 * excluded from the run or the run is cancelled. The database refuses a claim taken over without
 * being released and a payment by anyone but the claimant (migration 0029).
 *
 * Ending is recorded where this module sees it (cancel, compute, a run's lock) and is checked
 * everywhere else: a claim whose holder has ended (`live` false) is released before anything else
 * takes the row. `bonusPayer` decides only who should take an unclaimed row.
 */

export type BonusRow = typeof bonusRunPeople.$inferSelect;

export type ClaimHolder =
  { kind: 'run'; runPersonId: string } | { kind: 'settlement'; settlementId: string };

export const holderOf = (row: BonusRow): ClaimHolder | null =>
  row.claimRunPersonId
    ? { kind: 'run', runPersonId: row.claimRunPersonId }
    : row.claimSettlementId
      ? { kind: 'settlement', settlementId: row.claimSettlementId }
      : null;

/** Whether the holder of a row's claim is still committed to paying it (`claimIsLive`). */
export async function claimLive(t: ScopedSession, row: BonusRow): Promise<boolean> {
  if (row.claimSettlementId) {
    const [s] = await t.tx
      .select({ status: settlements.status })
      .from(settlements)
      .where(eq(settlements.id, row.claimSettlementId));
    return claimIsLive(s ? { kind: 'settlement', status: s.status } : null);
  }
  if (row.claimRunPersonId) {
    const [p] = await t.tx
      .select({ state: payrollRunPeople.state, runStatus: payrollRuns.status })
      .from(payrollRunPeople)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
      .where(eq(payrollRunPeople.id, row.claimRunPersonId));
    return claimIsLive(p ? { kind: 'run', runStatus: p.runStatus, personState: p.state } : null);
  }
  return false;
}

/** Payable, unpaid rows of approved bonus runs for these people, locked for the caller's transaction (unless `lock` is false). */
export async function lockDueRows(
  t: ScopedSession,
  input: {
    personIds: readonly string[];
    legalEntityId?: string;
    payMonth?: string;
    /** false for a read that takes no claim (staleness, the bonus view). */
    lock?: boolean;
  },
): Promise<{ row: BonusRow; payMonth: string; yearFrom: string; yearTo: string }[]> {
  if (input.personIds.length === 0) return [];
  const q = t.tx
    .select({ row: bonusRunPeople, run: bonusRuns })
    .from(bonusRunPeople)
    .innerJoin(bonusRuns, eq(bonusRuns.id, bonusRunPeople.runId))
    .where(
      and(
        eq(bonusRunPeople.orgId, t.actor.orgId),
        eq(bonusRuns.status, 'approved'),
        eq(bonusRunPeople.settledElsewhere, false),
        ne(bonusRunPeople.outcome, 'excluded'),
        isNull(bonusRunPeople.paidRunId),
        inArray(bonusRunPeople.personId, [...input.personIds]),
        ...(input.legalEntityId ? [eq(bonusRuns.legalEntityId, input.legalEntityId)] : []),
        ...(input.payMonth ? [eq(bonusRuns.payMonth, input.payMonth)] : []),
      ),
    )
    .orderBy(bonusRunPeople.id);
  const found = input.lock === false ? await q : await q.for('update', { of: bonusRunPeople });
  return found.map(({ row, run }) => ({
    row,
    payMonth: run.payMonth,
    yearFrom: run.yearFrom,
    yearTo: run.yearTo,
  }));
}

async function setClaim(t: ScopedSession, rowId: string, holder: ClaimHolder | null) {
  const [updated] = await t.tx
    .update(bonusRunPeople)
    .set({
      claimRunPersonId: holder?.kind === 'run' ? holder.runPersonId : null,
      claimSettlementId: holder?.kind === 'settlement' ? holder.settlementId : null,
      claimedAt: holder ? new Date() : null,
    })
    .where(eq(bonusRunPeople.id, rowId))
    .returning();
  return updated!;
}

/**
 * The rows a claimant carries: its own claims, and the unclaimed rows (or rows whose holder has
 * ended) that `bonusPayer` gives it. With `take`, the claims are written (the caller holds the row
 * locks from `lockDueRows`); without, nothing is written (a read: staleness, the bonus view).
 */
export async function claimRows(
  t: ScopedSession,
  rows: readonly BonusRow[],
  holder: ClaimHolder,
  options: { take: boolean; payrollMayTake?: (row: BonusRow) => boolean },
): Promise<BonusRow[]> {
  if (rows.length === 0) return [];
  const payers = await payerSettlements(
    t,
    rows.map((r) => r.personId),
  );
  const out: BonusRow[] = [];
  const me: ClaimRef =
    holder.kind === 'run'
      ? { kind: 'run', id: holder.runPersonId }
      : { kind: 'settlement', id: holder.settlementId };
  for (const row of rows) {
    const current = holderOf(row);
    const step = claimStep({
      current: current
        ? current.kind === 'run'
          ? { kind: 'run', id: current.runPersonId }
          : { kind: 'settlement', id: current.settlementId }
        : null,
      currentLive: current ? await claimLive(t, row) : false,
      me,
      should: bonusPayer(row, payers.get(row.personId) ?? []),
      payrollMayTake: options.payrollMayTake?.(row) ?? true,
    });
    if (step === 'skip') continue;
    if (step === 'carry' || !options.take) {
      out.push(row);
      continue;
    }
    // A holder that has ended is released first (the database refuses a takeover).
    if (step === 'release_and_take') await setClaim(t, row.id, null);
    out.push(await setClaim(t, row.id, holder));
  }
  return out;
}

/** Ends a settlement's claims, except on the rows it still carries. */
export async function releaseSettlementClaims(
  t: ScopedSession,
  settlementId: string,
  keep: readonly string[] = [],
): Promise<void> {
  await t.tx
    .update(bonusRunPeople)
    .set({ claimSettlementId: null, claimedAt: null })
    .where(
      and(
        eq(bonusRunPeople.claimSettlementId, settlementId),
        isNull(bonusRunPeople.paidRunId),
        ...(keep.length ? [notInArray(bonusRunPeople.id, [...keep])] : []),
      ),
    );
}

/** Ends the claims of run person rows that no longer carry a bonus (excluded from the run). */
export async function releaseRunClaims(
  t: ScopedSession,
  runPersonIds: readonly string[],
): Promise<void> {
  if (runPersonIds.length === 0) return;
  await t.tx
    .update(bonusRunPeople)
    .set({ claimRunPersonId: null, claimedAt: null })
    .where(
      and(
        inArray(bonusRunPeople.claimRunPersonId, [...runPersonIds]),
        isNull(bonusRunPeople.paidRunId),
      ),
    );
}

/** Marks rows paid by a payment of their claimant (the database checks the claimant paid it). */
export async function markClaimsPaid(
  t: ScopedSession,
  input: { runId: string; runPersonIds?: readonly string[]; settlementIds?: readonly string[] },
): Promise<string[]> {
  const people = input.runPersonIds ?? [];
  const settled = input.settlementIds ?? [];
  if (people.length === 0 && settled.length === 0) return [];
  const marked = await t.tx
    .update(bonusRunPeople)
    .set({ paidRunId: input.runId })
    .where(
      and(
        isNull(bonusRunPeople.paidRunId),
        or(
          ...(people.length ? [inArray(bonusRunPeople.claimRunPersonId, [...people])] : []),
          ...(settled.length ? [inArray(bonusRunPeople.claimSettlementId, [...settled])] : []),
        ),
      ),
    )
    .returning({ runId: bonusRunPeople.runId });
  return [...new Set(marked.map((m) => m.runId))];
}
