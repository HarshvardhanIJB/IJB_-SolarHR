import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { and, asc, eq } from '@solarhr/db/orm';
import { documentTypes, fileChecklistItems, onboardingChecklistItems } from '@solarhr/db';
import { FORM_TITLES } from '@solarhr/module-onboarding';
import { z } from 'zod';
import {
  CHECK_SOURCE_KINDS,
  CHECKLIST_AUDIT,
  EMPLOYMENT_TYPES,
  type CheckSourceKind,
  type EmploymentKind,
} from './constants';
import { can, need, needOrgWide } from './context';

/*
 * The checklist a company defines per kind of employee: which documents, joining papers and
 * statutory forms a complete file has. Nothing is assumed: a company with no lines has no gaps.
 */

export type ChecklistItemRow = typeof fileChecklistItems.$inferSelect;

export const checklistItemInput = z.object({
  employmentType: z.enum(EMPLOYMENT_TYPES),
  sourceKind: z.enum(CHECK_SOURCE_KINDS),
  sourceKey: z.string().trim().min(1).max(80),
  label: z.string().trim().min(2).max(120),
  needsSignature: z.boolean(),
  needsVerification: z.boolean(),
});
export type ChecklistItemInput = z.infer<typeof checklistItemInput>;

export interface ChecklistSource {
  kind: CheckSourceKind;
  key: string;
  label: string;
}

/** What a line can point at: document types, joining papers and statutory forms. */
export async function checklistSources(s: ScopedSession): Promise<ChecklistSource[]> {
  need(s, 'vault.checklist.manage');
  const types = await s.tx
    .select({ key: documentTypes.key, name: documentTypes.name })
    .from(documentTypes)
    .where(and(eq(documentTypes.orgId, s.actor.orgId), eq(documentTypes.active, true)))
    .orderBy(asc(documentTypes.name));
  const papers = await s.tx
    .select({ key: onboardingChecklistItems.key, label: onboardingChecklistItems.label })
    .from(onboardingChecklistItems)
    .where(eq(onboardingChecklistItems.orgId, s.actor.orgId))
    .orderBy(asc(onboardingChecklistItems.label));
  const distinct = new Map(papers.map((paper) => [paper.key, paper.label]));
  return [
    ...types.map((type) => ({ kind: 'document_type' as const, key: type.key, label: type.name })),
    ...[...distinct].map(([key, label]) => ({ kind: 'onboarding_item' as const, key, label })),
    ...Object.entries(FORM_TITLES).map(([key, label]) => ({
      kind: 'onboarding_form' as const,
      key,
      label,
    })),
  ];
}

export async function activeChecklist(
  s: ScopedSession,
): Promise<Map<EmploymentKind, ChecklistItemRow[]>> {
  const rows = await s.tx
    .select()
    .from(fileChecklistItems)
    .where(and(eq(fileChecklistItems.orgId, s.actor.orgId), eq(fileChecklistItems.active, true)))
    .orderBy(asc(fileChecklistItems.createdAt), asc(fileChecklistItems.label));
  const byType = new Map<EmploymentKind, ChecklistItemRow[]>();
  for (const row of rows) {
    const list = byType.get(row.employmentType) ?? [];
    list.push(row);
    byType.set(row.employmentType, list);
  }
  return byType;
}

export async function listChecklist(s: ScopedSession): Promise<ChecklistItemRow[]> {
  if (!can(s, 'vault.checklist.manage')) need(s, 'vault.file.read');
  return [...(await activeChecklist(s)).values()].flat();
}

/** Adds a line, or changes the one for the same employment type and source. */
export async function saveChecklistItem(
  s: ScopedSession,
  raw: ChecklistItemInput,
): Promise<ChecklistItemRow> {
  needOrgWide(s, 'vault.checklist.manage');
  const input = checklistItemInput.parse(raw);
  const known = await checklistSources(s);
  if (!known.some((src) => src.kind === input.sourceKind && src.key === input.sourceKey)) {
    throw new ValidationError('errors.vault.unknownSource');
  }
  // A plain document has nobody who checks it, so a line could never leave "awaiting".
  if (input.sourceKind === 'document_type' && input.needsVerification) {
    throw new ValidationError('errors.vault.noVerification');
  }
  const [before] = await s.tx
    .select()
    .from(fileChecklistItems)
    .where(
      and(
        eq(fileChecklistItems.orgId, s.actor.orgId),
        eq(fileChecklistItems.employmentType, input.employmentType),
        eq(fileChecklistItems.sourceKind, input.sourceKind),
        eq(fileChecklistItems.sourceKey, input.sourceKey),
      ),
    )
    .for('update');
  const values = { ...input, active: true, updatedBy: s.actor.userId };
  const [row] = before
    ? await s.tx
        .update(fileChecklistItems)
        .set(values)
        .where(eq(fileChecklistItems.id, before.id))
        .returning()
    : await s.tx
        .insert(fileChecklistItems)
        .values({ ...values, orgId: s.actor.orgId, createdBy: s.actor.userId })
        .returning();
  await s.audit({
    action: 'vault.checklist.save',
    entityType: CHECKLIST_AUDIT,
    entityId: row!.id,
    ...(before ? { before } : {}),
    after: row!,
  });
  return row!;
}

export async function removeChecklistItem(s: ScopedSession, id: string): Promise<void> {
  needOrgWide(s, 'vault.checklist.manage');
  const [row] = await s.tx
    .select()
    .from(fileChecklistItems)
    .where(and(eq(fileChecklistItems.orgId, s.actor.orgId), eq(fileChecklistItems.id, id)))
    .for('update');
  if (!row) throw new NotFoundError();
  if (!row.active) throw new ConflictError('errors.vault.alreadyRemoved');
  await s.tx
    .update(fileChecklistItems)
    .set({ active: false, updatedBy: s.actor.userId })
    .where(eq(fileChecklistItems.id, id));
  await s.audit({
    action: 'vault.checklist.remove',
    entityType: CHECKLIST_AUDIT,
    entityId: id,
    before: row,
  });
}
