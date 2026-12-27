import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { companyChangeRequests, legalEntities, locations, orgs, type Executor } from '@solarhr/db';
import { businessDate } from '../access/actor';
import { corePermissions as p } from '../access/permissions';
import { defineResource, type ScopedSession } from '../access/scope';
import { submitForApproval } from '../approvals/engine';
import { ConflictError, ValidationError } from '../errors';
import type { FieldChange } from './preview';

/*
 * The shared parts of a company set-up change: its table, its resource, how a proposal is recorded
 * and sent to the approval engine, and the checks every proposal makes first.
 */

export const COMPANY_APPROVAL_ENTITY = 'core.company_change';

export type CompanyChangeRow = typeof companyChangeRequests.$inferSelect;

export const companyChangesResource = defineResource({
  type: 'core.company_change',
  table: companyChangeRequests,
  permissions: {
    read: p['core.entity.read'],
    create: p['core.entity.manage'],
    update: p['core.entity.manage'],
    delete: p['core.entity.manage'],
  },
  scope: { entity: companyChangeRequests.legalEntityId },
  orgWideRead: true,
});

/** The day today in the organisation's own time zone. */
export async function companyToday(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata');
}

export function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Runs a parse; a refused one says why when the schema gave a message of ours, else "invalid". */
export function parseOrInvalid<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    const issues = (error as { issues?: { message?: string }[] }).issues ?? [];
    const own = issues.find((issue) => issue.message?.startsWith('errors.company.'));
    throw new ValidationError(own?.message ?? 'errors.company.invalid');
  }
}

export const SUBJECT_WORDS: Record<CompanyChangeRow['subject'], string> = {
  entity: 'legal entity',
  location: 'location',
  workflow_limit: 'approval route',
  document_type: 'document type',
  setting: 'company setting',
};

export const VERB: Record<CompanyChangeRow['kind'], string> = {
  create: 'Add',
  update: 'Change',
  close: 'Close',
  delete: 'Remove',
  set_limit: 'Set limit on',
};

/** The error a unique index raised, as the answer to the person: a taken code or a change already waiting. */
function conflictOf(error: unknown): ConflictError | null {
  const e = error as {
    code?: string;
    constraint?: string;
    cause?: { code?: string; constraint?: string };
  };
  const code = e.cause?.code ?? e.code;
  if (code !== '23505') return null;
  const constraint = e.cause?.constraint ?? e.constraint ?? '';
  return new ConflictError(
    constraint === 'company_change_open_code_uq'
      ? 'errors.company.codeTaken'
      : 'errors.company.changePending',
  );
}

/** Locks the row a change is about until the transaction ends (a close approved meanwhile waits). */
export async function lockTarget(
  s: ScopedSession,
  subject: 'entity' | 'location',
  id: string,
): Promise<void> {
  const table = subject === 'entity' ? legalEntities : locations;
  await s.tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.orgId, s.actor.orgId), eq(table.id, id)))
    .for('update');
}

export async function assertNoOpenChange(
  s: ScopedSession,
  subject: CompanyChangeRow['subject'],
  targetId: string,
) {
  const [open] = await s.tx
    .select({ id: companyChangeRequests.id })
    .from(companyChangeRequests)
    .where(
      and(
        eq(companyChangeRequests.orgId, s.actor.orgId),
        eq(companyChangeRequests.subject, subject),
        eq(companyChangeRequests.targetId, targetId),
        inArray(companyChangeRequests.status, ['pending']),
      ),
    );
  if (open) throw new ConflictError('errors.company.changePending');
}

/** A code is free when nothing has it and no waiting proposal asks for it. */
export async function assertCodeFree(
  s: ScopedSession,
  subject: 'entity' | 'location' | 'document_type',
  code: string,
  existing: PromiseLike<unknown[]>,
): Promise<void> {
  if ((await existing).length > 0) throw new ConflictError('errors.company.codeTaken');
  const [waiting] = await s.tx
    .select({ id: companyChangeRequests.id })
    .from(companyChangeRequests)
    .where(
      and(
        eq(companyChangeRequests.orgId, s.actor.orgId),
        eq(companyChangeRequests.subject, subject),
        eq(companyChangeRequests.kind, 'create'),
        eq(companyChangeRequests.status, 'pending'),
        sql`${companyChangeRequests.payload}->>'code' = ${code}`,
      ),
    );
  if (waiting) throw new ConflictError('errors.company.codeTaken');
}

export interface RecordInput {
  subject: CompanyChangeRow['subject'];
  kind: CompanyChangeRow['kind'];
  targetId: string | null;
  label: string;
  /** The proposed values (identifiers sealed). `code` or `key` names a new record; `preview` is what the approver reads. */
  payload: Record<string, unknown>;
  preview: FieldChange[];
  effectiveOn: string | null;
  reason: string | null;
  legalEntityId: string | null;
}

/** Records a proposal and sends it to the approval engine. Returns the request and its approval's id. */
export async function record(s: ScopedSession, values: RecordInput) {
  const { preview, payload, ...rest } = values;
  let request: CompanyChangeRow;
  try {
    const [row] = await s.tx
      .insert(companyChangeRequests)
      .values({
        orgId: s.actor.orgId,
        ...rest,
        payload: { ...payload, preview },
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning();
    request = row!;
  } catch (error) {
    throw conflictOf(error) ?? error;
  }
  await s.audit({
    action: 'company.change.propose',
    entityType: COMPANY_APPROVAL_ENTITY,
    entityId: request.id,
    after: {
      subject: values.subject,
      kind: values.kind,
      targetId: values.targetId,
      label: values.label,
      changes: preview,
    },
  });
  const approval = await submitForApproval(s, {
    entityType: COMPANY_APPROVAL_ENTITY,
    entityId: request.id,
    makerId: s.actor.userId!,
    title: `${VERB[values.kind]} ${SUBJECT_WORDS[values.subject]}: ${values.label}`.slice(0, 200),
    facts: {
      subject: values.subject,
      kind: values.kind,
      ...(values.legalEntityId ? { legalEntityId: values.legalEntityId } : {}),
    },
  });
  return { request, approvalRequestId: approval.id };
}
