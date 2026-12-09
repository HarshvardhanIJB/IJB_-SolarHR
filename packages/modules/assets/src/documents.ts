import { and, eq } from '@solarhr/db/orm';
import { documentUploadIntents } from '@solarhr/db';
import { NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import {
  completeUpload,
  listDocuments,
  listDocumentOwnerTypes,
  registerDocumentOwner,
  requestDownload,
  requestUpload,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { ASSET_OWNER_TYPE, AUDIT, DOCUMENT_TYPES } from './constants';
import { delegated } from './context';
import { assetsPermissions as p } from './permissions';
import { requireAsset } from './register';

/* Photos and purchase documents of a piece of equipment, kept in the document store. */

const GRANTS = ['documents.document.read', 'documents.document.upload'] as const;
const ASSET_TYPES: readonly string[] = [DOCUMENT_TYPES.photo, DOCUMENT_TYPES.purchase];

export async function assetDocuments(s: ScopedSession, assetId: string) {
  await requireAsset(s, assetId, p['assets.register.read']);
  const rows = await listDocuments(delegated(s, GRANTS), {
    ownerEntityType: ASSET_OWNER_TYPE,
    ownerEntityId: assetId,
  });
  return rows.map((r) => ({
    id: r.document.id,
    title: r.document.title,
    typeKey: r.typeKey,
    typeName: r.typeName,
  }));
}

export async function requestAssetUpload(
  s: ScopedSession,
  assetId: string,
  input: {
    typeKey: string;
    title: string;
    fileName: string;
    mediaType: string;
    sizeBytes: number;
  },
  deps: DocumentDeps = {},
) {
  const asset = await requireAsset(s, assetId, p['assets.register.manage']);
  if (!ASSET_TYPES.includes(input.typeKey)) throw new ValidationError('errors.assets.invalid');
  return requestUpload(
    delegated(s, GRANTS),
    {
      ...input,
      ownerEntityType: ASSET_OWNER_TYPE,
      ownerEntityId: assetId,
      subjectUserId: null,
      legalEntityId: asset.legalEntityId,
      departmentId: asset.departmentId,
    },
    deps,
  );
}

export async function completeAssetUpload(
  s: ScopedSession,
  assetId: string,
  intentId: string,
  deps: DocumentDeps = {},
): Promise<{ documentId: string }> {
  await requireAsset(s, assetId, p['assets.register.manage']);
  const [intent] = await s.tx
    .select({ ownerId: documentUploadIntents.ownerEntityId })
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    );
  if (intent?.ownerId !== assetId) throw new NotFoundError();
  const result = await completeUpload(delegated(s, GRANTS), intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  await s.audit({
    action: 'assets.asset.document',
    entityType: AUDIT.asset,
    entityId: assetId,
    metadata: { documentId: result.document.id },
  });
  return { documentId: result.document.id };
}

export async function assetDocumentLink(
  s: ScopedSession,
  assetId: string,
  documentId: string,
  deps: DocumentDeps = {},
) {
  const documents = await assetDocuments(s, assetId);
  if (!documents.some((d) => d.id === documentId)) throw new NotFoundError();
  return requestDownload(delegated(s, GRANTS), documentId, {}, deps);
}

/** Lets the generic document routes attach to equipment, under the register's own scope. */
export function registerAssetDocumentOwners(): void {
  if (!listDocumentOwnerTypes().includes(ASSET_OWNER_TYPE))
    registerDocumentOwner(ASSET_OWNER_TYPE, async (s, assetId) => {
      const asset = await requireAsset(s, assetId, p['assets.register.manage']);
      return {
        legalEntityId: asset.legalEntityId,
        departmentId: asset.departmentId,
        subjectUserId: null,
      };
    });
}
