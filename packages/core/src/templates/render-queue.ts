import { and, asc, eq, sql } from '@solarhr/db/orm';
import { documentRenderRequests, documentTypes, type Database } from '@solarhr/db';
import { businessDate, hasPermission, loadActor } from '../access/actor';
import { withScope, type ScopedSession } from '../access/scope';
import { getFieldCipher } from '../crypto/sensitive';
import { AccessDeniedError, DomainError, NotFoundError, ValidationError } from '../errors';
import { resolveDocumentOwner } from '../documents/owners';
import { legalEntitiesResource } from '../resources';
import type { DocumentDeps } from '../documents/service';
import { orgs } from '@solarhr/db';
import type { MergeData } from './fields';
import { checkMergeData, parseFields } from './merge';
import { generateDocument, type GenerateInput, type PdfRenderer } from './generate';
import { templatePermissions } from './permissions';
import { getPublishedVersion } from './service';

/*
 * PDF generation is asked for by the web app and done by the worker, which owns the browser.
 * The request row holds the merge data encrypted; it is removed once the document exists. The
 * worker acts as the requester, so their permissions apply when the PDF is produced.
 */

const PURPOSE = 'document_render_requests.data';
/** Failed attempts before a request is given up on. */
export const RENDER_MAX_ATTEMPTS = 3;

function serialize(data: MergeData): string {
  return JSON.stringify(data, (_key, value) =>
    typeof value === 'bigint' ? { $bigint: value.toString() } : value,
  );
}

function deserialize(text: string): MergeData {
  return JSON.parse(text, (_key, value) =>
    value && typeof value === 'object' && '$bigint' in value
      ? BigInt(value.$bigint as string)
      : value,
  ) as MergeData;
}

/**
 * What a client may ask for: the template, the data and the owner record. The letterhead entity,
 * department and person come from the owner registry, never from the request.
 */
export type RenderRequestInput = Omit<
  GenerateInput,
  'documentId' | 'legalEntityId' | 'departmentId' | 'subjectUserId'
>;

/** Queues a PDF for the worker. Checks the template, data, entity and permission up front. */
export async function queueRender(
  s: ScopedSession,
  input: RenderRequestInput,
  now: Date = new Date(),
): Promise<{ requestId: string }> {
  if (!hasPermission(s.actor, templatePermissions['templates.document.generate'])) {
    throw new AccessDeniedError();
  }
  const { template, version } = await getPublishedVersion(s, input.templateKey);
  checkMergeData(parseFields(version.fields), input.data);
  const owner = await resolveDocumentOwner(s, input.ownerEntityType, input.ownerEntityId);
  // The letter is issued by the owner's legal entity, which must also be visible to the caller.
  if (!owner.legalEntityId) throw new ValidationError('errors.templates.ownerHasNoEntity');
  await s.get(legalEntitiesResource, owner.legalEntityId);
  const typeKey = input.documentTypeKey ?? template.documentTypeKey;
  const [type] = typeKey
    ? await s.tx
        .select({ id: documentTypes.id })
        .from(documentTypes)
        .where(and(eq(documentTypes.orgId, s.actor.orgId), eq(documentTypes.key, typeKey)))
    : [];
  if (!type) throw new NotFoundError('errors.templates.noDocumentType');
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const dataEnc = await getFieldCipher().encrypt(serialize(input.data), {
    orgId: s.actor.orgId,
    purpose: PURPOSE,
  });
  const [row] = await s.tx
    .insert(documentRenderRequests)
    .values({
      orgId: s.actor.orgId,
      templateVersionId: version.id,
      dataEnc,
      revealSensitive: input.revealSensitive ?? false,
      legalEntityId: owner.legalEntityId,
      departmentId: owner.departmentId,
      subjectUserId: owner.subjectUserId,
      ownerEntityType: input.ownerEntityType,
      ownerEntityId: input.ownerEntityId,
      documentTypeId: type.id,
      title: input.title ?? template.name,
      issueDate: input.issueDate ?? businessDate(org?.timezone ?? 'UTC', now),
      requestedBy: s.actor.userId!,
    })
    .returning({ id: documentRenderRequests.id });
  await s.audit({
    action: 'template.render.queue',
    entityType: 'templates.template_version',
    entityId: version.id,
    metadata: { requestId: row!.id },
  });
  return { requestId: row!.id };
}

export interface RenderStatus {
  status: 'queued' | 'running' | 'done' | 'failed';
  documentId: string | null;
  letterNumber: string | null;
  errorCode: string | null;
}

/** Status of a request, visible to the person who made it. */
export async function getRenderStatus(s: ScopedSession, requestId: string): Promise<RenderStatus> {
  const [row] = await s.tx
    .select()
    .from(documentRenderRequests)
    .where(
      and(
        eq(documentRenderRequests.orgId, s.actor.orgId),
        eq(documentRenderRequests.id, requestId),
        eq(documentRenderRequests.requestedBy, s.actor.userId ?? ''),
      ),
    );
  if (!row) throw new NotFoundError();
  return {
    status: row.status,
    documentId: row.resultDocumentId,
    letterNumber: row.letterNumber,
    errorCode: row.errorCode,
  };
}

export type RenderOutcome = 'done' | 'failed' | 'retry' | 'skipped';

/** Renders one queued request (called by the worker). Safe to call twice: the claim is atomic. */
export async function processRenderRequest(
  db: Database,
  requestId: string,
  deps: { renderer: PdfRenderer } & DocumentDeps,
): Promise<RenderOutcome> {
  const [claimed] = await db
    .update(documentRenderRequests)
    .set({ status: 'running', attempts: sql`${documentRenderRequests.attempts} + 1` })
    .where(
      and(eq(documentRenderRequests.id, requestId), eq(documentRenderRequests.status, 'queued')),
    )
    .returning();
  if (!claimed) return 'skipped';
  try {
    const actor = await loadActor(db, { orgId: claimed.orgId, userId: claimed.requestedBy });
    const [type] = claimed.documentTypeId
      ? await db
          .select({ key: documentTypes.key })
          .from(documentTypes)
          .where(eq(documentTypes.id, claimed.documentTypeId))
      : [];
    await withScope(db, actor, async (s) => {
      const data = deserialize(
        await getFieldCipher().decrypt(claimed.dataEnc!, {
          orgId: claimed.orgId,
          purpose: PURPOSE,
        }),
      );
      const [version] = await s.tx
        .execute<{ key: string }>(
          sql`
        select t.key from document_templates t
          join document_template_versions v on v.template_id = t.id
         where v.id = ${claimed.templateVersionId}`,
        )
        .then((r) => r.rows);
      const result = await generateDocument(
        s,
        {
          templateKey: version!.key,
          data,
          legalEntityId: claimed.legalEntityId,
          ownerEntityType: claimed.ownerEntityType,
          ownerEntityId: claimed.ownerEntityId,
          subjectUserId: claimed.subjectUserId,
          departmentId: claimed.departmentId,
          title: claimed.title,
          issueDate: claimed.issueDate,
          ...(type ? { documentTypeKey: type.key } : {}),
          revealSensitive: claimed.revealSensitive,
        },
        deps,
      );
      await s.tx
        .update(documentRenderRequests)
        .set({
          status: 'done',
          resultDocumentId: result.documentId,
          letterNumber: result.letterNumber,
          dataEnc: null,
          errorCode: null,
        })
        .where(eq(documentRenderRequests.id, claimed.id));
    });
    return 'done';
  } catch (error) {
    const permanent = error instanceof DomainError;
    const giveUp = permanent || claimed.attempts >= RENDER_MAX_ATTEMPTS;
    await db
      .update(documentRenderRequests)
      .set({
        status: giveUp ? 'failed' : 'queued',
        errorCode: error instanceof DomainError ? error.code : 'errors.internal',
        ...(giveUp ? { dataEnc: null } : {}),
      })
      .where(eq(documentRenderRequests.id, claimed.id));
    // Log the class of failure only: render input can hold sensitive values.
    console.warn(`[pdf] request ${claimed.id} failed: ${(error as Error).name}`);
    return giveUp ? 'failed' : 'retry';
  }
}

/** Renders every queued request, oldest first. */
export async function runRenderSweep(
  db: Database,
  deps: { renderer: PdfRenderer } & DocumentDeps,
  limit = 20,
): Promise<{ done: number; failed: number }> {
  const queued = await db
    .select({ id: documentRenderRequests.id })
    .from(documentRenderRequests)
    .where(eq(documentRenderRequests.status, 'queued'))
    .orderBy(asc(documentRenderRequests.createdAt))
    .limit(limit);
  const result = { done: 0, failed: 0 };
  for (const { id } of queued) {
    const outcome = await processRenderRequest(db, id, deps);
    if (outcome === 'done') result.done += 1;
    if (outcome === 'failed') result.failed += 1;
  }
  return result;
}
