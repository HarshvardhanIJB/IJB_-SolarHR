import { and, eq, sql } from '@solarhr/db/orm';
import { openingPayBatches, openingPayRecords } from '@solarhr/db';
import { AccessDeniedError, ConflictError, type ScopedSession } from '@solarhr/core';
import { entitySpans } from '@solarhr/module-payroll-run';
import { BATCH_AUDIT } from './constants';
import { currentYear, peopleInScope, requirePermission } from './context';
import { loadBatch, rejectRecords } from './imports';
import { openingPayPermissions as p } from './permissions';
import { quarterSums, sealReturns, storedReturns, withBrought } from './returns';
import { firstLockedMonths, monthProblem } from './rules';

/*
 * The approver's decision, run inside its transaction: the records become the approved version of
 * each person, all together or not at all.
 */

export async function commitBatch(session: ScopedSession, batchId: string): Promise<void> {
  requirePermission(session, p['opening_pay.figures.approve']);
  const batch = await loadBatch(session, batchId, true);
  if (batch.status !== 'awaiting_approval')
    throw new ConflictError('errors.openingPay.notAwaiting');
  const records = await session.tx
    .select()
    .from(openingPayRecords)
    .where(eq(openingPayRecords.batchId, batchId));
  const ids = [...new Set(records.map((r) => r.personId))];
  // The approver must reach every person in it, and none of them may be the approver.
  const reach = await peopleInScope(session, p['opening_pay.figures.approve'], ids);
  if (ids.length !== batch.peopleCount || reach.size !== ids.length)
    throw new AccessDeniedError('errors.openingPay.outOfScope');
  if ([...reach.values()].some((person) => person.userId === session.actor.userId))
    throw new AccessDeniedError('errors.openingPay.ownFigures');

  // Checked again: a run may have been locked, or an employment changed, since the upload.
  const year = await currentYear(session);
  const taxYear = { label: batch.taxYear, start: batch.taxYearStart, end: batch.taxYearEnd };
  const spans = await entitySpans(session, ids);
  const locked = await firstLockedMonths(session, ids, taxYear);
  for (const r of records)
    for (const month of r.months) {
      const problem = monthProblem({
        month,
        legalEntityId: r.legalEntityId,
        currentMonth: year.month,
        taxYear,
        spans: spans.get(r.personId) ?? [],
        firstLocked: locked.get(`${r.personId}:${r.legalEntityId}`),
      });
      if (problem) throw new ConflictError('errors.openingPay.stale');
    }

  // A statement never takes the place of figures approved meanwhile.
  for (const r of records) {
    if (r.kind !== 'no_earlier_pay') continue;
    const [figures] = await session.tx
      .select({ id: openingPayRecords.id })
      .from(openingPayRecords)
      .where(
        and(
          eq(openingPayRecords.orgId, session.actor.orgId),
          eq(openingPayRecords.personId, r.personId),
          eq(openingPayRecords.legalEntityId, r.legalEntityId),
          eq(openingPayRecords.taxYear, r.taxYear),
          eq(openingPayRecords.status, 'approved'),
          eq(openingPayRecords.kind, 'figures'),
        ),
      )
      .limit(1);
    if (figures) throw new ConflictError('errors.openingPay.stale');
  }

  const at = new Date();
  for (const r of records) {
    const next = await session.tx.execute<{ n: number }>(
      sql`select coalesce(max(version_no), 0)::int + 1 as n from opening_pay_records
          where org_id = ${session.actor.orgId}::uuid and person_id = ${r.personId}::uuid
            and legal_entity_id = ${r.legalEntityId}::uuid and tax_year = ${r.taxYear}`,
    );
    await session.tx
      .update(openingPayRecords)
      .set({
        status: 'approved',
        versionNo: next.rows[0]!.n,
        approvedBy: session.actor.userId,
        approvedAt: at,
        updatedBy: session.actor.userId,
      })
      .where(and(eq(openingPayRecords.id, r.id), eq(openingPayRecords.status, 'pending')));
  }
  // What the approver typed from the returns is kept with the totals as they now stand.
  const typed = await storedReturns(session, batch);
  const returnCheckEnc = typed.length
    ? await sealReturns(session, withBrought(typed, await quarterSums(session, batch)))
    : null;
  await session.tx
    .update(openingPayBatches)
    .set({
      ...(returnCheckEnc ? { returnCheckEnc } : {}),
      status: 'committed',
      approvedBy: session.actor.userId,
      decidedAt: at,
      updatedBy: session.actor.userId,
    })
    .where(eq(openingPayBatches.id, batchId));
  await session.audit({
    action: 'opening_pay.figures.approve',
    entityType: BATCH_AUDIT,
    entityId: batchId,
    metadata: { people: ids.length, records: records.length },
  });
}

export async function rejectBatch(session: ScopedSession, batchId: string): Promise<void> {
  const batch = await loadBatch(session, batchId, true);
  await rejectRecords(session, batch);
}

/** Sent back or withdrawn: it waits for its maker again. */
export async function reopenBatch(session: ScopedSession, batchId: string): Promise<void> {
  await session.tx
    .update(openingPayBatches)
    .set({ status: 'dry_run_clean' })
    .where(eq(openingPayBatches.id, batchId));
}
