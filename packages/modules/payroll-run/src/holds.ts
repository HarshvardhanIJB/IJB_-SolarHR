import { and, asc, desc, eq, inArray, ne } from '@solarhr/db/orm';
import { approvalRequests, payrollHolds, payrollRunPeople, payrollRuns } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  submitForApproval,
  withdrawRequest,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, HOLD_ENTITY } from './constants';
import { namesOf, require_, trustedSession, userNames } from './context';
import { payrollRunPermissions as p } from './permissions';
import { guardRelease, lockRunRow } from './release-check';
import { runsResource } from './resources';

/*
 * Hold and release. Holding a person's pay in a run keeps them in the calculation (their statutory
 * deductions and tax are worked out and shown) and leaves them out of the payment; another person
 * approves the hold. A hold is released in a later regular run or in a supplementary run: the held
 * net is then paid there, nothing is calculated twice. A leaver can be held the same way for final
 * settlement (a later package).
 */

export type HoldRow = typeof payrollHolds.$inferSelect;

/** Locks the run row first (the lock order in `release-check.ts`), then checks it on what is there now. */
async function draftRun(s: ScopedSession, runId: string) {
  const run = await lockRunRow(s, runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  if (run.computeState === 'running' || run.computeState === 'queued')
    throw new ConflictError('errors.payrollRun.computing');
  return run;
}

/** Proposes holding a person's pay in a draft run. Pending until another person approves. Needs `payroll.hold.request`. */
export async function requestHold(
  s: ScopedSession,
  input: { runId: string; personId: string; reason: string },
): Promise<HoldRow> {
  require_(s, p['payroll.hold.request']);
  const run = await draftRun(s, input.runId);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.payrollRun.reasonRequired');
  const [row] = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.runId, run.id),
        eq(payrollRunPeople.personId, input.personId),
      ),
    );
  if (!row) throw new NotFoundError();
  if (row.state !== 'included') throw new ConflictError('errors.payrollRun.personNotIncluded');
  // A row that releases held pay is paid in this run, never held again (WP-37 review 7).
  if (row.releasesRowId !== null) throw new ConflictError('errors.payrollRun.releaseNotHeld');
  const [open] = await s.tx
    .select({ id: payrollHolds.id })
    .from(payrollHolds)
    .where(
      and(
        eq(payrollHolds.orgId, s.actor.orgId),
        eq(payrollHolds.runId, run.id),
        eq(payrollHolds.personId, input.personId),
        inArray(payrollHolds.status, ['pending', 'approved']),
      ),
    );
  if (open) throw new ConflictError('errors.payrollRun.holdOpen');
  const [hold] = await s.tx
    .insert(payrollHolds)
    .values({
      orgId: s.actor.orgId,
      runId: run.id,
      personId: input.personId,
      reason,
      status: 'pending',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'payroll.hold.requested',
    entityType: AUDIT.hold,
    entityId: hold!.id,
    after: { runId: run.id, personId: input.personId },
  });
  const name = (await namesOf(s, [input.personId])).get(input.personId) ?? '';
  await submitForApproval(s, {
    entityType: HOLD_ENTITY,
    entityId: hold!.id,
    makerId: s.actor.userId!,
    title: `Hold pay: ${name}`.slice(0, 200),
    facts: { legalEntityId: run.legalEntityId, subjectId: input.personId },
  });
  return hold!;
}

/** Withdraws a pending hold, or lifts an approved one while the run is still a draft. */
export async function liftHold(s: ScopedSession, holdId: string): Promise<void> {
  require_(s, p['payroll.hold.request']);
  const [hold] = await s.tx
    .select()
    .from(payrollHolds)
    .where(and(eq(payrollHolds.orgId, s.actor.orgId), eq(payrollHolds.id, holdId)));
  if (!hold) throw new NotFoundError();
  const t = trustedSession(s);
  if (hold.status === 'pending') {
    // Withdrawing goes through the engine, which locks its request and then (for an approval) the
    // run: the run is not locked here first, or the two orders could meet. Withdrawing changes no row
    // of the run.
    const current = await s.get(runsResource, hold.runId);
    if (current.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
    if (current.computeState === 'running' || current.computeState === 'queued')
      throw new ConflictError('errors.payrollRun.computing');
    const [request] = await s.tx
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, s.actor.orgId),
          eq(approvalRequests.entityType, HOLD_ENTITY),
          eq(approvalRequests.entityId, hold.id),
          inArray(approvalRequests.status, ['pending', 'sent_back']),
        ),
      );
    if (request) await withdrawRequest(s, request.id, { comment: null });
    return;
  }
  const run = await draftRun(s, hold.runId);
  // The hold as it is now, under the run's lock: an approval or a lift may have committed meanwhile.
  const [now] = await t.tx
    .select({ status: payrollHolds.status })
    .from(payrollHolds)
    .where(eq(payrollHolds.id, hold.id))
    .for('update');
  if (now?.status !== 'approved') throw new ConflictError('errors.payrollRun.notPending');
  await t.tx
    .update(payrollHolds)
    .set({ status: 'withdrawn', decidedAt: new Date() })
    .where(eq(payrollHolds.id, hold.id));
  await t.tx
    .update(payrollRunPeople)
    .set({ state: 'included', reason: null })
    .where(and(eq(payrollRunPeople.runId, run.id), eq(payrollRunPeople.personId, hold.personId)));
  await s.audit({
    action: 'payroll.hold.lifted',
    entityType: AUDIT.hold,
    entityId: hold.id,
    after: { runId: run.id },
  });
}

export interface HoldView {
  id: string;
  runId: string;
  personId: string;
  personName: string;
  reason: string;
  status: HoldRow['status'];
  requestedBy: string;
  requestedAt: string;
  approvalId: string | null;
  releasedInRunId: string | null;
}

async function viewsOf(s: ScopedSession, rows: HoldRow[]): Promise<HoldView[]> {
  const names = await namesOf(
    s,
    rows.map((r) => r.personId),
  );
  const makers = await userNames(
    s,
    rows.map((r) => r.createdBy),
  );
  const approvals = rows.length
    ? await s.tx
        .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.orgId, s.actor.orgId),
            eq(approvalRequests.entityType, HOLD_ENTITY),
            inArray(
              approvalRequests.entityId,
              rows.map((r) => r.id),
            ),
          ),
        )
        .orderBy(asc(approvalRequests.createdAt))
    : [];
  const approvalOf = new Map(approvals.map((a) => [a.entityId, a.id]));
  return rows.map((h) => ({
    id: h.id,
    runId: h.runId,
    personId: h.personId,
    personName: names.get(h.personId) ?? '',
    reason: h.reason,
    status: h.status as HoldRow['status'],
    requestedBy: makers.get(h.createdBy ?? '') ?? '',
    requestedAt: h.createdAt.toISOString(),
    approvalId: approvalOf.get(h.id) ?? null,
    releasedInRunId: h.releasedInRunId,
  }));
}

/** The holds of a run. Needs `payroll.hold.read`. */
export async function listHolds(s: ScopedSession, input: { runId: string }): Promise<HoldView[]> {
  require_(s, p['payroll.hold.read']);
  await s.get(runsResource, input.runId);
  const rows = await s.tx
    .select()
    .from(payrollHolds)
    .where(and(eq(payrollHolds.orgId, s.actor.orgId), eq(payrollHolds.runId, input.runId)))
    .orderBy(desc(payrollHolds.createdAt));
  return viewsOf(s, rows);
}

/** Approved holds of locked runs of a pay group that have not been released, and are not already chosen for a run. */
export async function releasableHolds(
  s: ScopedSession,
  input: { payGroupId: string },
): Promise<(HoldView & { periodFrom: string; periodTo: string })[]> {
  require_(s, p['payroll.hold.read']);
  const rows = await s.tx
    .select({ h: payrollHolds, r: payrollRuns })
    .from(payrollHolds)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollHolds.runId))
    .where(
      and(
        eq(payrollHolds.orgId, s.actor.orgId),
        eq(payrollHolds.status, 'approved'),
        eq(payrollRuns.payGroupId, input.payGroupId),
        inArray(payrollRuns.status, ['locked', 'paid']),
      ),
    )
    .orderBy(asc(payrollRuns.periodFrom));
  const visible: typeof rows = [];
  for (const row of rows) {
    if (await s.allows(runsResource, p['payroll.run.read'], row.r)) visible.push(row);
  }
  const chosen = visible.length
    ? await s.tx
        .select({ releases: payrollRunPeople.releasesRowId })
        .from(payrollRunPeople)
        .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
        .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), ne(payrollRuns.status, 'cancelled')))
    : [];
  const taken = new Set(chosen.map((c) => c.releases).filter(Boolean));
  const heldRows = visible.length
    ? await s.tx
        .select({
          id: payrollRunPeople.id,
          runId: payrollRunPeople.runId,
          personId: payrollRunPeople.personId,
        })
        .from(payrollRunPeople)
        .where(
          and(
            eq(payrollRunPeople.orgId, s.actor.orgId),
            inArray(payrollRunPeople.runId, [...new Set(visible.map((v) => v.h.runId))]),
          ),
        )
    : [];
  const rowOf = new Map(heldRows.map((r) => [`${r.runId}:${r.personId}`, r.id]));
  const keep = visible.filter((v) => !taken.has(rowOf.get(`${v.h.runId}:${v.h.personId}`) ?? ''));
  const views = await viewsOf(
    s,
    keep.map((v) => v.h),
  );
  return views.map((v, i) => ({
    ...v,
    periodFrom: keep[i]!.r.periodFrom,
    periodTo: keep[i]!.r.periodTo,
  }));
}

/**
 * Chooses a hold to be released in a draft run of the same pay group (a later regular run or a
 * supplementary run): the person's held net is paid there. Needs `payroll.hold.request`.
 */
export async function selectRelease(
  s: ScopedSession,
  input: { runId: string; holdId: string },
): Promise<void> {
  require_(s, p['payroll.hold.request']);
  const run = await draftRun(s, input.runId);
  if (run.kind === 'off_cycle') throw new ConflictError('errors.payrollRun.offCycleNoRelease');
  const [hold] = await s.tx
    .select({ h: payrollHolds, r: payrollRuns })
    .from(payrollHolds)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollHolds.runId))
    .where(and(eq(payrollHolds.orgId, s.actor.orgId), eq(payrollHolds.id, input.holdId)));
  if (!hold) throw new NotFoundError();
  await s.get(runsResource, hold.r.id);
  // The hold's lock, after the run's: two runs choosing it at once wait here, and the second then
  // sees the first's choice (payroll release races, item 1). The unique index is the backstop.
  const [lockedHold] = await s.tx
    .select({ status: payrollHolds.status })
    .from(payrollHolds)
    .where(eq(payrollHolds.id, hold.h.id))
    .for('update');
  if (lockedHold?.status !== 'approved' || !['locked', 'paid'].includes(hold.r.status))
    throw new ConflictError('errors.payrollRun.holdNotReleasable');
  if (hold.r.payGroupId !== run.payGroupId)
    throw new ConflictError('errors.payrollRun.holdOtherGroup');
  if (run.kind === 'regular' && run.periodFrom <= hold.r.periodFrom)
    throw new ConflictError('errors.payrollRun.releaseLater');
  const [heldRow] = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(
      and(eq(payrollRunPeople.runId, hold.r.id), eq(payrollRunPeople.personId, hold.h.personId)),
    );
  if (!heldRow) throw new NotFoundError();
  const [taken] = await s.tx
    .select({ id: payrollRunPeople.id })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.releasesRowId, heldRow.id),
        ne(payrollRuns.status, 'cancelled'),
        ne(payrollRuns.id, run.id),
      ),
    );
  if (taken) throw new ConflictError('errors.payrollRun.holdAlreadyChosen');
  const t = trustedSession(s);
  const [mine] = await t.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.runId, run.id), eq(payrollRunPeople.personId, hold.h.personId)));
  // Not while the person has a hold in this run, pending or approved: once approved the row would
  // be held and the release with it (WP-37 review 8).
  const [open] = await t.tx
    .select({ id: payrollHolds.id })
    .from(payrollHolds)
    .where(
      and(
        eq(payrollHolds.runId, run.id),
        eq(payrollHolds.personId, hold.h.personId),
        inArray(payrollHolds.status, ['pending', 'approved']),
      ),
    );
  if (open) throw new ConflictError('errors.payrollRun.releaseHoldOpen');
  if (mine) {
    // Added to the person's own row only while it is paid in this run: an excluded or held row would
    // let the lock mark the hold released while nothing pays it (WP-37 review 7).
    if (mine.state !== 'included') throw new ConflictError('errors.payrollRun.releaseNotIncluded');
    // One row releases one held month. A second one is refused, never put in the first's place:
    // the first would stay held with nobody told (it goes in another run, or is taken off first).
    if (mine.releasesRowId === heldRow.id) return;
    if (mine.releasesRowId !== null) throw new ConflictError('errors.payrollRun.releaseRowTaken');
    await guardRelease(() =>
      t.tx
        .update(payrollRunPeople)
        .set({ releasesRowId: heldRow.id })
        .where(eq(payrollRunPeople.id, mine.id)),
    );
  } else {
    // A writer that does not take the run's lock may add the person at the same moment: the run's
    // one-row-per-person key then refuses with a message, never raw (item 2).
    await guardRelease(() =>
      t.tx.insert(payrollRunPeople).values({
        orgId: s.actor.orgId,
        runId: run.id,
        personId: heldRow.personId,
        employmentId: heldRow.employmentId,
        legalEntityId: heldRow.legalEntityId,
        state: 'included',
        mode: 'release',
        releasesRowId: heldRow.id,
      }),
    );
  }
  await s.audit({
    action: 'payroll.hold.release_chosen',
    entityType: AUDIT.hold,
    entityId: hold.h.id,
    after: { inRunId: run.id },
  });
}

/** Takes a chosen release back out of a draft run. */
export async function unselectRelease(
  s: ScopedSession,
  input: { runId: string; personId: string },
): Promise<void> {
  require_(s, p['payroll.hold.request']);
  const run = await draftRun(s, input.runId);
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.runId, run.id), eq(payrollRunPeople.personId, input.personId)));
  if (!row?.releasesRowId) throw new NotFoundError();
  if (row.mode === 'release')
    await t.tx.delete(payrollRunPeople).where(eq(payrollRunPeople.id, row.id));
  else
    await t.tx
      .update(payrollRunPeople)
      .set({ releasesRowId: null })
      .where(eq(payrollRunPeople.id, row.id));
  const [held] = await t.tx
    .select({ runId: payrollRunPeople.runId, personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .where(eq(payrollRunPeople.id, row.releasesRowId));
  const [hold] = held
    ? await t.tx
        .select({ id: payrollHolds.id })
        .from(payrollHolds)
        .where(
          and(
            eq(payrollHolds.runId, held.runId),
            eq(payrollHolds.personId, held.personId),
            eq(payrollHolds.status, 'approved'),
          ),
        )
    : [];
  await s.audit({
    action: 'payroll.hold.release_unchosen',
    entityType: hold ? AUDIT.hold : AUDIT.person,
    entityId: hold?.id ?? row.id,
    before: { inRunId: run.id },
  });
}

let registered = false;

/** Declares the approval entity of holds (idempotent). */
export function registerHoldApproval(): void {
  if (registered) return;
  registered = true;
  const decide =
    (status: 'approved' | 'rejected' | 'withdrawn') =>
    async ({ trusted, request }: { trusted: ScopedSession; request: { entityId: string } }) => {
      if (status === 'approved') {
        // Approving holds the person's row: the run's lock first (after the engine's request lock),
        // then the hold, then the row. A run sent on meanwhile is not changed under its verifier.
        const [asked] = await trusted.tx
          .select({ runId: payrollHolds.runId })
          .from(payrollHolds)
          .where(
            and(eq(payrollHolds.orgId, trusted.actor.orgId), eq(payrollHolds.id, request.entityId)),
          );
        if (!asked) throw new NotFoundError();
        const run = await lockRunRow(trusted, asked.runId);
        if (run.status !== 'draft' && run.status !== 'cancelled')
          throw new ConflictError('errors.payrollRun.holdRunMovedOn');
        // A compute holds its people's rows and takes the run row last: waiting here for the
        // person's row while holding the run's lock would deadlock with it (review of 6374923).
        if (run.computeState === 'running' || run.computeState === 'queued')
          throw new ConflictError('errors.payrollRun.holdComputing');
      }
      const [hold] = await trusted.tx
        .update(payrollHolds)
        .set({ status, decidedAt: new Date() })
        .where(
          and(eq(payrollHolds.orgId, trusted.actor.orgId), eq(payrollHolds.id, request.entityId)),
        )
        .returning();
      if (!hold) throw new NotFoundError();
      if (status === 'approved') {
        // A row that releases held pay is paid in this run, never held (WP-37 review 8): the
        // release is taken off the row first.
        const [row] = await trusted.tx
          .select({ releasesRowId: payrollRunPeople.releasesRowId })
          .from(payrollRunPeople)
          .where(
            and(
              eq(payrollRunPeople.runId, hold.runId),
              eq(payrollRunPeople.personId, hold.personId),
            ),
          );
        if (row?.releasesRowId) throw new ConflictError('errors.payrollRun.holdOnRelease');
        await guardRelease(() =>
          trusted.tx
            .update(payrollRunPeople)
            .set({ state: 'held', reason: hold.reason })
            .where(
              and(
                eq(payrollRunPeople.runId, hold.runId),
                eq(payrollRunPeople.personId, hold.personId),
              ),
            ),
        );
      }
      await trusted.audit({
        action: `payroll.hold.${status}`,
        entityType: AUDIT.hold,
        entityId: hold.id,
        after: { runId: hold.runId, status },
      });
    };
  defineApprovalEntity({
    entityType: HOLD_ENTITY,
    subject: 'person',
    readPermission: p['payroll.hold.read'],
    onApproved: decide('approved'),
    onRejected: decide('rejected'),
    onSentBack: decide('rejected'),
    onWithdrawn: decide('withdrawn'),
  });
}
