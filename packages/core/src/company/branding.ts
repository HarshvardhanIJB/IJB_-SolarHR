import { and, eq } from '@solarhr/db/orm';
import { companyChangeRequests } from '@solarhr/db';
import { corePermissions as p } from '../access/permissions';
import { ScopedSession } from '../access/scope';
import { getFieldCipher } from '../crypto/sensitive';
import { storeDocument, type DocumentDeps } from '../documents/service';
import { AccessDeniedError, ConflictError, ValidationError } from '../errors';
import { legalEntitiesResource } from '../resources';
import { getObjectStore } from '../storage';
import { entityImages } from '../templates/images';
import type { FieldChange } from './preview';
import { assertNoOpenChange, companyToday, lockTarget, record } from './record';

/*
 * The logo and the letterhead of a legal entity, printed on its documents. A picture is filed in
 * the document store and then proposed like any other change to the entity: it shows on no paper
 * until a second person approves it.
 */

export const BRANDING_DOC_TYPE = 'company_branding';

export interface BrandingFile {
  fileName: string;
  mediaType: string;
  bytes: Uint8Array;
}

export interface BrandingProposal {
  entityId: string;
  /** A new picture, `null` to take the present one off, or left out to keep it. */
  logo?: BrandingFile | null | undefined;
  letterhead?: BrandingFile | null | undefined;
  reason?: string | null | undefined;
}

const PARTS = [
  { part: 'logo', column: 'logoFileKey' },
  { part: 'letterhead', column: 'letterheadFileKey' },
] as const;

/** The caller's session with the two grants filing a picture needs, after the checks here. */
const filing = (s: ScopedSession) =>
  new ScopedSession(
    s.tx,
    {
      ...s.actor,
      grants: [
        ...s.actor.grants,
        ...['documents.document.upload', 'documents.document.read'].map((permission) => ({
          permission,
          scopeType: 'all' as const,
          scopeRef: null,
          departmentIds: [],
          roleKey: 'company-branding',
        })),
      ],
    },
    getFieldCipher(),
  );

export async function proposeBrandingChange(
  s: ScopedSession,
  input: BrandingProposal,
  deps: DocumentDeps = {},
) {
  await lockTarget(s, 'entity', input.entityId);
  const entity = await s.get(legalEntitiesResource, input.entityId);
  if (!s.actor.userId || !(await s.allows(legalEntitiesResource, p['core.entity.manage'], entity)))
    throw new AccessDeniedError();
  if (entity.closedOn) throw new ConflictError('errors.company.entityClosed');
  await assertNoOpenChange(s, 'entity', entity.id);

  const payload: Record<string, unknown> = {};
  const preview: FieldChange[] = [];
  for (const { part, column } of PARTS) {
    const file = input[part];
    if (file === undefined || (file === null && entity[column] === null)) continue;
    let key: string | null = null;
    if (file) {
      const stored = await storeDocument(
        filing(s),
        {
          typeKey: BRANDING_DOC_TYPE,
          ownerEntityType: legalEntitiesResource.type,
          ownerEntityId: entity.id,
          legalEntityId: entity.id,
          title: `${entity.legalName}: ${part}`,
          fileName: file.fileName,
          mediaType: file.mediaType,
          bytes: file.bytes,
        },
        deps,
      );
      key = stored.version.storageKey;
    }
    payload[column] = key;
    preview.push({
      field: part,
      before: entity[column] ? 'Set' : null,
      after: file ? file.fileName : null,
    });
  }
  if (preview.length === 0) throw new ValidationError('errors.company.nothingChanged');
  return record(s, {
    subject: 'entity',
    kind: 'update',
    targetId: entity.id,
    label: entity.legalName,
    payload,
    preview,
    effectiveOn: await companyToday(s.tx, s.actor.orgId),
    reason: input.reason?.trim() || null,
    legalEntityId: entity.id,
  });
}

export interface BrandingView {
  /** Data URIs of what prints today. */
  logo: string | null;
  letterhead: string | null;
  /** What waits for a second person: a part left out is not being changed. */
  waiting: { logo?: string | null; letterhead?: string | null } | null;
}

/** The pictures of an entity, and any waiting for approval. Needs `core.entity.manage` for it. */
export async function getBranding(
  s: ScopedSession,
  entityId: string,
  deps: DocumentDeps = {},
): Promise<BrandingView> {
  const entity = await s.get(legalEntitiesResource, entityId);
  if (!(await s.allows(legalEntitiesResource, p['core.entity.manage'], entity)))
    throw new AccessDeniedError();
  const store = deps.store ?? getObjectStore();
  const now = await entityImages(entity, store);
  const pending = await s.tx
    .select({ payload: companyChangeRequests.payload })
    .from(companyChangeRequests)
    .where(
      and(
        eq(companyChangeRequests.orgId, s.actor.orgId),
        eq(companyChangeRequests.subject, 'entity'),
        eq(companyChangeRequests.targetId, entity.id),
        eq(companyChangeRequests.status, 'pending'),
      ),
    );
  const payload = pending[0]?.payload as Record<string, unknown> | undefined;
  let waiting: BrandingView['waiting'] = null;
  if (payload && PARTS.some((x) => x.column in payload)) {
    const next = await entityImages(
      {
        logoFileKey: (payload['logoFileKey'] as string | null | undefined) ?? null,
        letterheadFileKey: (payload['letterheadFileKey'] as string | null | undefined) ?? null,
      },
      store,
    );
    waiting = {
      ...('logoFileKey' in payload ? { logo: next.logo } : {}),
      ...('letterheadFileKey' in payload ? { letterhead: next.letterhead } : {}),
    };
  }
  return { ...now, waiting };
}
