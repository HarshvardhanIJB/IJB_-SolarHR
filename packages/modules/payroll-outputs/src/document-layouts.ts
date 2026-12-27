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
import { payrollRunNow, payrollRunToday } from '@solarhr/module-payroll-run';
import { AUDIT, LAYOUT_ENTITY } from './constants';
import { namesOfUsers, require_ } from './context';
import { payrollOutputsPermissions as p } from './permissions';
import {
  defaultLayout,
  MIN_TYPE_PT,
  oneSheetType,
  parseDocumentLayout,
  type DocumentLayout,
  type FullIdentifier,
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
  T extends {
    legalEntityId: string | null;
    effectiveFrom: string;
    decidedAt: Date | null;
    createdAt?: Date;
  },
>(rows: readonly T[], legalEntityId: string | null, date: string): T | null {
  const usable = rows.filter(
    (r) =>
      r.effectiveFrom <= date && (r.legalEntityId === null || r.legalEntityId === legalEntityId),
  );
  const rank = (r: T) =>
    `${r.legalEntityId === null ? 0 : 1}|${r.effectiveFrom}|${r.decidedAt?.toISOString() ?? ''}|${r.createdAt?.toISOString() ?? ''}`;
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
 * The layout a run's register is issued in: approved by the time the run was locked, for its month.
 * One approved later, or dated back, leaves the runs already locked as they were issued.
 */
export function pickForRun<
  T extends {
    legalEntityId: string | null;
    effectiveFrom: string;
    decidedAt: Date | null;
    createdAt?: Date;
  },
>(
  rows: readonly T[],
  run: { legalEntityId: string; periodTo: string; lockedAt: Date | null },
): T | null {
  const { lockedAt } = run;
  const issued = lockedAt
    ? rows.filter((r) => r.decidedAt !== null && r.decidedAt <= lockedAt)
    : rows;
  return pickLayout(issued, run.legalEntityId, run.periodTo);
}

export async function layoutForRun<D extends LayoutDocument>(
  s: ScopedSession,
  document: D,
  run: { legalEntityId: string; periodTo: string; lockedAt: Date | null },
): Promise<LayoutInForce<D>> {
  const row = pickForRun(await approvedLayouts(s, document), run);
  return row
    ? { id: row.id, layout: parseDocumentLayout(document, row.layout) }
    : { id: null, layout: defaultLayout(document) };
}

/**
 * Which identifiers a paper may print in full is a permission, not part of how it looks: it is asked
 * of today, whatever month the paper is for, and both must say yes. The layout in force for the
 * entity today must print them, so no company-wide approval widens an entity that has its own; and
 * the newest approved decision covering the entity must print them too, so a later company-wide
 * "off" reaches an entity's earlier "on".
 */
export async function identifiersPermitted(
  s: ScopedSession,
  document: 'payslip' | 'settlement',
  legalEntityId: string,
): Promise<FullIdentifier[]> {
  const today = await payrollRunToday(s, payrollRunNow());
  const approved = await approvedLayouts(s, document);
  const order = (r: Row) => `${r.decidedAt?.toISOString() ?? ''}|${r.createdAt.toISOString()}`;
  const newest = approved
    .filter(
      (r) =>
        r.effectiveFrom <= today && (r.legalEntityId === null || r.legalEntityId === legalEntityId),
    )
    .reduce<Row | null>((best, r) => (!best || order(r) > order(best) ? r : best), null);
  const inForce = pickLayout(approved, legalEntityId, today);
  if (!newest || !inForce) return [];
  const printed = (r: Row) => parseDocumentLayout(document, r.layout).fullIdentifiers;
  const allowed = printed(newest);
  return printed(inForce).filter((identifier) => allowed.includes(identifier));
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

/** Whether the reader may read an entity's layouts, and so see its name and pictures. */
export const mayReadEntity = (s: ScopedSession, legalEntityId: string): Promise<boolean> =>
  s.allows(documentLayoutsResource, p['payroll.doclayout.read'], {
    orgId: s.actor.orgId,
    legalEntityId,
  });

/** Refuses a reader another entity's layout, or a page drawn with its name and pictures. */
export async function requireReadableEntity(
  s: ScopedSession,
  legalEntityId: string | null,
): Promise<void> {
  require_(s, 'payroll.doclayout.read');
  if (legalEntityId && !(await mayReadEntity(s, legalEntityId))) throw new AccessDeniedError();
}

/** The rows of entities this reader may read; a company-wide layout applies to every entity. */
async function readable(s: ScopedSession, rows: readonly Row[]): Promise<Row[]> {
  const seen = new Map<string, boolean>();
  for (const { legalEntityId } of rows)
    if (legalEntityId && !seen.has(legalEntityId))
      seen.set(
        legalEntityId,
        await s.allows(documentLayoutsResource, p['payroll.doclayout.read'], {
          orgId: s.actor.orgId,
          legalEntityId,
        }),
      );
  return rows.filter((r) => r.legalEntityId === null || seen.get(r.legalEntityId));
}

export interface PendingLayout extends LayoutVersionView {
  approvalRequestId: string | null;
}

/** Every proposal waiting for its second person, of any document and entity. */
export async function pendingLayouts(s: ScopedSession): Promise<PendingLayout[]> {
  require_(s, 'payroll.doclayout.read');
  const waiting = await s.tx
    .select()
    .from(payrollDocumentLayouts)
    .where(
      and(
        eq(payrollDocumentLayouts.orgId, s.actor.orgId),
        eq(payrollDocumentLayouts.status, 'pending'),
      ),
    )
    .orderBy(asc(payrollDocumentLayouts.createdAt));
  const rows = await readable(s, waiting);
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
  const mine = await readable(
    s,
    rows.filter((r) => r.legalEntityId === input.legalEntityId),
  );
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

/** What entities with a layout of their own may print in full today. */
async function permittedToEntities(
  s: ScopedSession,
  document: 'payslip' | 'settlement',
): Promise<FullIdentifier[]> {
  const rows = await approvedLayouts(s, document);
  const found = new Set<FullIdentifier>();
  for (const id of new Set(rows.flatMap((r) => (r.legalEntityId ? [r.legalEntityId] : []))))
    for (const identifier of await identifiersPermitted(s, document, id)) found.add(identifier);
  return [...found].sort();
}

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
  // A company-wide change that prints less also ends the "on" of an entity with a layout of its own
  // (`identifiersPermitted`), which the approver would not guess: the title says so.
  const ends =
    input.legalEntityId === null && layout.document !== 'register'
      ? (await permittedToEntities(s, layout.document)).filter((id) => !full.includes(id))
      : [];
  await submitForApproval(s, {
    entityType: LAYOUT_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId,
    // Named whenever the proposal prints them: approving it is what permits it, whatever its date.
    title: [
      `Change the ${WORDS[input.document]} layout`,
      ...(full.length ? [`printing ${full.join(', ')} in full`] : []),
      ...(ends.length
        ? [`ending full ${ends.join(', ')} for entities with a layout of their own`]
        : []),
    ].join(', '),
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
