import { and, eq } from '@solarhr/db/orm';
import { documentTypes, type companyChangeRequests } from '@solarhr/db';
import { hasPermission } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import {
  documentTypeInUse,
  removeDocumentType,
  upsertDocumentType,
  validateTypeInput,
  type DocumentTypeInput,
} from '../documents/service';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { documentPermissions } from '../documents/permissions';
import { asText, diffFields, type FieldChange } from './preview';
import { assertCodeFree, assertNoOpenChange, companyToday, parseOrInvalid, record } from './record';
import { documentTypeProposalSchema, type DocumentTypeProposal } from './schema';

/*
 * Document types are company set-up like entities and locations: every change (add, change,
 * remove) is proposed by one user and approved by another, because a type decides who may read a
 * document, whether it is sensitive, whether consent is needed and how long it is kept. A type the
 * product itself files under (shipped as reference data) can be changed, never removed.
 */

type Row = typeof documentTypes.$inferSelect;
type Change = typeof companyChangeRequests.$inferSelect;

const FIELDS = [
  'name',
  'allowedMediaTypes',
  'maxSizeBytes',
  'expires',
  'reminderLeadDays',
  'retentionDays',
  'sensitive',
  'readPermission',
  'consentRequired',
  'consentPurpose',
  'consentTextVersion',
  'active',
] as const;

const NOT_VALUES = new Set(['kind', 'key', 'reason']);

function requireManage(s: ScopedSession) {
  if (!hasPermission(s.actor, documentPermissions['documents.type.manage']))
    throw new AccessDeniedError();
}

async function typeByKey(s: ScopedSession, key: string): Promise<Row | undefined> {
  const [row] = await s.tx
    .select()
    .from(documentTypes)
    .where(and(eq(documentTypes.orgId, s.actor.orgId), eq(documentTypes.key, key)));
  return row;
}

/** Proposes adding, changing or removing a document type. Needs `documents.type.manage`. */
export async function proposeDocumentTypeChange(s: ScopedSession, raw: DocumentTypeProposal) {
  requireManage(s);
  const input = parseOrInvalid(() => documentTypeProposalSchema.parse(raw));
  const orgId = s.actor.orgId;
  const today = await companyToday(s.tx, orgId);
  const reason = input.reason ?? null;
  const existing = await typeByKey(s, input.key);

  if (input.kind === 'create') {
    await assertCodeFree(
      s,
      'document_type',
      input.key,
      s.tx
        .select({ id: documentTypes.id })
        .from(documentTypes)
        .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.key, input.key))),
    );
    const values: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input))
      if (v !== undefined && !NOT_VALUES.has(k)) values[k] = v;
    validateTypeInput({ key: input.key, ...values } as DocumentTypeInput);
    return record(s, {
      subject: 'document_type',
      kind: 'create',
      targetId: null,
      label: input.name,
      payload: { code: input.key, ...values },
      preview: FIELDS.filter((f) => values[f] !== undefined).map((field) => ({
        field,
        before: null,
        after: asText(values[field]),
      })),
      effectiveOn: today,
      reason,
      legalEntityId: null,
    });
  }

  if (!existing) throw new NotFoundError('errors.documents.unknownType');
  await assertNoOpenChange(s, 'document_type', existing.id);

  if (input.kind === 'delete') {
    if (existing.shipped) throw new ConflictError('errors.documents.typeIsProduct');
    if (await documentTypeInUse(s, existing)) throw new ConflictError('errors.documents.typeInUse');
    return record(s, {
      subject: 'document_type',
      kind: 'delete',
      targetId: existing.id,
      label: existing.name,
      payload: { code: existing.key },
      preview: [{ field: 'removed', before: existing.name, after: null }],
      effectiveOn: today,
      reason,
      legalEntityId: null,
    });
  }

  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input))
    if (v !== undefined && !NOT_VALUES.has(k)) patch[k] = v;
  const preview = diffFields(existing as unknown as Record<string, unknown>, patch, FIELDS);
  if (preview.length === 0) throw new ValidationError('errors.company.nothingChanged');
  validateTypeInput({ ...existing, ...patch } as DocumentTypeInput);
  return record(s, {
    subject: 'document_type',
    kind: 'update',
    targetId: existing.id,
    label: (patch['name'] as string | undefined) ?? existing.name,
    payload: { ...patch, code: existing.key },
    preview,
    effectiveOn: today,
    reason,
    legalEntityId: null,
  });
}

/** Writes an approved document type change; `trusted` holds the rights an approver may not. */
export async function applyDocumentTypeChange(
  trusted: ScopedSession,
  change: Change,
  payload: Record<string, unknown>,
): Promise<{ targetId: string | null; summary: Record<string, unknown>; changes: FieldChange[] }> {
  const key = String(payload['code']);
  if (change.kind === 'delete') {
    await removeDocumentType(trusted, key);
    return { targetId: null, summary: { removed: true, key }, changes: [] };
  }
  const existing = await typeByKey(trusted, key);
  if (change.kind === 'create' && existing) throw new ConflictError('errors.company.codeTaken');
  if (change.kind === 'update' && !existing)
    throw new NotFoundError('errors.documents.unknownType');
  const values: Record<string, unknown> = {};
  for (const field of FIELDS) if (field in payload) values[field] = payload[field];
  const input = {
    key,
    name: (values['name'] as string | undefined) ?? existing?.name ?? key,
    allowedMediaTypes:
      (values['allowedMediaTypes'] as string[] | undefined) ?? existing?.allowedMediaTypes ?? [],
    maxSizeBytes: (values['maxSizeBytes'] as number | undefined) ?? existing?.maxSizeBytes ?? 0,
    ...values,
  } as DocumentTypeInput;
  const saved = await upsertDocumentType(trusted, input);
  return { targetId: saved.id, summary: { key }, changes: [] };
}
