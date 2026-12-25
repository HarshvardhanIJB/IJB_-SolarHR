import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import { approvalRequests, payrollDocumentLayouts } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  defineApprovalEntity,
  defineResource,
  legalEntitiesResource,
  submitForApproval,
  ValidationError,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, LAYOUT_ENTITY } from './constants';
import { namesOfUsers, require_ } from './context';
import { payrollOutputsPermissions as p } from './permissions';
import {
  defaultLayout,
  MIN_TYPE_PT,
  oneSheetType,
  parseDocumentLayout,
  type DocumentLayout,
  type LayoutDocument,
  type LayoutOf,
} from './pure';

/*
 * A company's own layouts. A version is proposed by one person, approved by another and applies
 * from its date to documents of that date or later; it is never edited. Where a company has set
 * nothing, the product's own layout applies (`layoutId` null).
 */

export const documentLayoutsResource = defineResource({
  type: 'payroll.document_layout',
  table: payrollDocumentLayouts,
  permissions: {
    read: p['payroll.doclayout.read'],
    create: p['payroll.doclayout.manage'],
    update: p['payroll.doclayout.manage'],
    delete: p['payroll.doclayout.manage'],
  },
  scope: { entity: payrollDocumentLayouts.legalEntityId },
});

type Row = typeof payrollDocumentLayouts.$inferSelect;

/** The version that applies: the entity's own before the company-wide one, the latest date first. */
export function pickLayout<
  T extends { legalEntityId: string | null; effectiveFrom: string; decidedAt: Date | null },
>(rows: readonly T[], legalEntityId: string | null, date: string): T | null {
  const usable = rows.filter(
    (r) =>
      r.effectiveFrom <= date && (r.legalEntityId === null || r.legalEntityId === legalEntityId),
  );
  const rank = (r: T) =>
    `${r.legalEntityId === null ? 0 : 1}|${r.effectiveFrom}|${r.decidedAt?.toISOString() ?? ''}`;
  return usable.reduce<T | null>((best, r) => (!best || rank(r) > rank(best) ? r : best), null);
}

export interface LayoutInForce<D extends LayoutDocument> {
  /** Null: the product's own layout. */
  id: string | null;
  layout: LayoutOf<D>;
}

/** One version by id, whatever applies now: what a stored file was drawn with. */
export async function layoutById<D extends LayoutDocument>(
  s: ScopedSession,
  document: D,
  id: string,
): Promise<LayoutOf<D>> {
  const [row] = await s.tx
    .select({ layout: payrollDocumentLayouts.layout })
    .from(payrollDocumentLayouts)
    .where(
      and(
        eq(payrollDocumentLayouts.orgId, s.actor.orgId),
        eq(payrollDocumentLayouts.id, id),
        eq(payrollDocumentLayouts.document, document),
      ),
    );
  return row ? parseDocumentLayout(document, row.layout) : defaultLayout(document);
}

/** Every approved version of a document, for `pickLayout`. No permission check. */
export async function approvedLayouts(s: ScopedSession, document: LayoutDocument): Promise<Row[]> {
  return s.tx
    .select()
    .from(payrollDocumentLayouts)
    .where(
      and(
        eq(payrollDocumentLayouts.orgId, s.actor.orgId),
        eq(payrollDocumentLayouts.document, document),
        eq(payrollDocumentLayouts.status, 'approved'),
      ),
    );
}

/**
 * The layout a document of this date is drawn with. No permission check: documents are drawn by the
 * jobs and by the module's own checked procedures.
 */
export async function layoutInForce<D extends LayoutDocument>(
  s: ScopedSession,
  document: D,
  legalEntityId: string | null,
  date: string,
): Promise<LayoutInForce<D>> {
  const rows = await approvedLayouts(s, document);
  const row = pickLayout(rows, legalEntityId, date);
  return row
    ? { id: row.id, layout: parseDocumentLayout(document, row.layout) }
    : { id: null, layout: defaultLayout(document) };
}

export interface LayoutVersionView {
  id: string;
  document: LayoutDocument;
  legalEntityId: string | null;
  effectiveFrom: string;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  note: string | null;
  proposedBy: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  layout: DocumentLayout;
}

export interface PendingLayout extends LayoutVersionView {
  approvalRequestId: string | null;
}

/** Every proposal waiting for its second person, of any document and entity. */
export async function pendingLayouts(s: ScopedSession): Promise<PendingLayout[]> {
  require_(s, 'payroll.doclayout.read');
  const rows = await s.tx
    .select()
    .from(payrollDocumentLayouts)
    .where(
      and(
        eq(payrollDocumentLayouts.orgId, s.actor.orgId),
        eq(payrollDocumentLayouts.status, 'pending'),
      ),
    )
    .orderBy(asc(payrollDocumentLayouts.createdAt));
  if (rows.length === 0) return [];
  const names = await namesOfUsers(
    s,
    rows.map((r) => r.createdBy),
  );
  const approvals = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, LAYOUT_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const latest = new Map(approvals.map((a) => [a.entityId, a.id]));
  return rows.map((r) => ({ ...view(r, names), approvalRequestId: latest.get(r.id) ?? null }));
}

/** The versions of a document for an entity (or the company-wide ones), newest first. */
export async function listLayoutVersions(
  s: ScopedSession,
  input: { document: LayoutDocument; legalEntityId: string | null },
): Promise<LayoutVersionView[]> {
  require_(s, 'payroll.doclayout.read');
  const rows = await s.tx
    .select()
    .from(payrollDocumentLayouts)
    .where(
      and(
        eq(payrollDocumentLayouts.orgId, s.actor.orgId),
        eq(payrollDocumentLayouts.document, input.document),
      ),
    )
    .orderBy(desc(payrollDocumentLayouts.createdAt));
  const mine = rows.filter((r) => r.legalEntityId === input.legalEntityId);
  const names = await namesOfUsers(s, [
    ...mine.map((r) => r.createdBy),
    ...mine.map((r) => r.decidedBy),
  ]);
  return mine.map((r) => view(r, names));
}

const view = (r: Row, names: Map<string, string>): LayoutVersionView => ({
  id: r.id,
  document: r.document as LayoutDocument,
  legalEntityId: r.legalEntityId,
  effectiveFrom: r.effectiveFrom,
  status: r.status as LayoutVersionView['status'],
  note: r.note,
  proposedBy: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
  decidedBy: r.decidedBy ? (names.get(r.decidedBy) ?? null) : null,
  decidedAt: r.decidedAt?.toISOString() ?? null,
  layout: parseDocumentLayout(r.document as LayoutDocument, r.layout),
});

const WORDS: Record<LayoutDocument, string> = {
  payslip: 'payslip',
  register: 'salary register',
  settlement: 'settlement statement',
};

const identifiersOf = (layout: DocumentLayout): string[] =>
  layout.document === 'register' ? [] : [...layout.fullIdentifiers].sort();

/** May this person propose a layout for this entity (or, with none, for the whole company)? */
export async function canPropose(s: ScopedSession, legalEntityId: string | null): Promise<boolean> {
  return s.allows(documentLayoutsResource, p['payroll.doclayout.manage'], {
    orgId: s.actor.orgId,
    legalEntityId,
  });
}

/** A layout as drafted on the screen, or the screen's own words for why it cannot be used. */
export function draftLayout<D extends LayoutDocument>(document: D, value: unknown): LayoutOf<D> {
  try {
    return parseDocumentLayout(document, value);
  } catch {
    throw new ValidationError('errors.payrollOutputs.layoutInvalid');
  }
}

/** Proposes a layout; it applies only once someone else approves it. */
export async function proposeLayout(
  s: ScopedSession,
  input: {
    document: LayoutDocument;
    legalEntityId: string | null;
    effectiveFrom: string;
    layout: unknown;
    note?: string | null | undefined;
  },
): Promise<{ id: string }> {
  if (!s.actor.userId || !(await canPropose(s, input.legalEntityId))) throw new AccessDeniedError();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom))
    throw new ValidationError('errors.payrollOutputs.layoutDate');
  const layout: DocumentLayout = draftLayout(input.document, input.layout);
  if (layout.document === 'register' && layout.design === 'columns' && layout.fit === 'one_sheet') {
    const payslip = await layoutInForce(s, 'payslip', input.legalEntityId, input.effectiveFrom);
    if (oneSheetType(layout, payslip.layout) < MIN_TYPE_PT)
      throw new ValidationError('errors.payrollOutputs.layoutTooWide');
  }
  // The entity must be one the caller can see.
  if (input.legalEntityId) await s.get(legalEntitiesResource, input.legalEntityId);
  const waiting = await s.tx
    .select({ legalEntityId: payrollDocumentLayouts.legalEntityId })
    .from(payrollDocumentLayouts)
    .where(
      and(
        eq(payrollDocumentLayouts.orgId, s.actor.orgId),
        eq(payrollDocumentLayouts.document, input.document),
        eq(payrollDocumentLayouts.status, 'pending'),
      ),
    );
  if (waiting.some((w) => w.legalEntityId === input.legalEntityId))
    throw new ConflictError('errors.payrollOutputs.layoutWaiting');
  const before = await layoutInForce(s, input.document, input.legalEntityId, input.effectiveFrom);
  const [row] = await s.tx
    .insert(payrollDocumentLayouts)
    .values({
      orgId: s.actor.orgId,
      document: input.document,
      legalEntityId: input.legalEntityId,
      effectiveFrom: input.effectiveFrom,
      layout: layout as unknown as Record<string, unknown>,
      note: input.note?.trim() || null,
      createdBy: s.actor.userId,
    })
    .returning();
  const full = identifiersOf(layout);
  const added = full.filter((i) => !identifiersOf(before.layout).includes(i));
  await submitForApproval(s, {
    entityType: LAYOUT_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId,
    title: added.length
      ? `Change the ${WORDS[input.document]} layout, printing ${added.join(', ')} in full`
      : `Change the ${WORDS[input.document]} layout`,
    facts: input.legalEntityId ? { legalEntityId: input.legalEntityId } : {},
  });
  await s.audit({
    action: 'payroll.document_layout.proposed',
    entityType: AUDIT.documentLayout,
    entityId: row!.id,
    metadata: {
      document: input.document,
      legalEntityId: input.legalEntityId,
      effectiveFrom: input.effectiveFrom,
      fullIdentifiers: full,
    },
  });
  return { id: row!.id };
}

async function decide(
  { session, trusted, request }: ApprovalOutcomeContext,
  status: 'approved' | 'rejected' | 'withdrawn',
) {
  const [row] = await trusted.tx
    .select()
    .from(payrollDocumentLayouts)
    .where(eq(payrollDocumentLayouts.id, request.entityId))
    .for('update');
  if (!row || row.status !== 'pending')
    throw new ConflictError('errors.payrollOutputs.layoutNotWaiting');
  if (status === 'approved' && row.createdBy === session.actor.userId)
    throw new ConflictError('errors.payrollOutputs.layoutOwnApproval');
  await trusted.tx
    .update(payrollDocumentLayouts)
    .set({ status, decidedBy: session.actor.userId, decidedAt: new Date() })
    .where(eq(payrollDocumentLayouts.id, row.id));
  await session.audit({
    action: `payroll.document_layout.${status}`,
    entityType: AUDIT.documentLayout,
    entityId: row.id,
    metadata: {
      document: row.document,
      effectiveFrom: row.effectiveFrom,
      fullIdentifiers: identifiersOf(
        parseDocumentLayout(row.document as LayoutDocument, row.layout),
      ),
    },
  });
}

let registered = false;
export function registerLayoutApprovals(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: LAYOUT_ENTITY,
    subject: 'none',
    noSubjectReason: 'A layout is how the company’s papers look, not anything about one person.',
    readPermission: 'payroll.doclayout.read',
    onApproved: (context) => decide(context, 'approved'),
    onRejected: (context) => decide(context, 'rejected'),
    // Sent back, it stays waiting: its maker sends it again as it is, or withdraws it (a version is
    // never edited). No handler, so nothing closes it under an open request.
    onWithdrawn: (context) => decide(context, 'withdrawn'),
  });
}
