import { createHash, randomInt } from 'node:crypto';
import { and, asc, eq, inArray, lte, sql } from '@solarhr/db/orm';
import {
  documentVersions,
  documents,
  orgs,
  signatures,
  signingRequests,
  signingRequestSigners,
  users,
  type Database,
} from '@solarhr/db';
import { hasPermission, systemActor } from '../access/actor';
import { ScopedSession, withScope } from '../access/scope';
import { getFieldCipher } from '../crypto/sensitive';
import {
  loadReadable,
  readVersionBytes,
  servedVersionId,
  storeDocument,
  type DocumentDeps,
  type DocumentVersionRow,
} from '../documents/service';
import { contentMatchesMediaType } from '../documents/media';
import { documentPermissions, documentsResource } from '../documents/permissions';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { notifySafely } from '../documents/safe-notify';
import { getObjectStore, sha256Hex } from '../storage';
import { DEFAULT_CONSENT_TEXT, esignEvents, esignPermissions as p } from './events';
import { assertSignatureMethodAccepted } from './policy';
import { buildSignedPdf, readManifest, type SignedEntry } from './pdf';

/*
 * In-house e-signature (CORE-10). A signer signs as their authenticated self: the signer is always
 * the session user, never a value from the request. Each signature appends evidence (time, IP,
 * user agent, the consent sentence shown, hashes) and produces a new document version: the
 * original plus signature blocks plus a certificate page.
 */

export type SigningRequestRow = typeof signingRequests.$inferSelect;
export type SignerRow = typeof signingRequestSigners.$inferSelect;
export type SignatureRow = typeof signatures.$inferSelect;

const AUDIT = 'esign.signing_request';
const MAX_SIGNERS = 6;
const MAX_PNG_BYTES = 200 * 1024;

export interface SignerInput {
  userId: string;
  /** Capacity printed in the signature block, e.g. "Employee". */
  roleLabel: string;
}

export interface CreateRequestInput {
  documentId: string;
  /** Defaults to the document's current version. */
  versionId?: string | undefined;
  /** In signing order. */
  signers: SignerInput[];
  expiresAt: Date;
  title?: string | undefined;
  consentText?: string | undefined;
  blockPlacement?: 'last_page' | 'own_page' | undefined;
}

// Consonants only: no digit run, no vowels (so no words), nothing the notification guard looks for.
const REFERENCE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';

/** `ESG-KTWB-ZHQD-XNPL`: 20^12 combinations, readable on a printed certificate, never sensitive-looking. */
export function generateSigningReference(): string {
  const group = () =>
    Array.from({ length: 4 }, () => REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)]).join(
      '',
    );
  return `ESG-${group()}-${group()}-${group()}`;
}

function reference(): string {
  return generateSigningReference();
}

/** Creates a signing request for a document version. Needs `esign.request.create` and read access. */
export async function createSigningRequest(
  s: ScopedSession,
  input: CreateRequestInput,
  deps: DocumentDeps = {},
): Promise<SigningRequestRow> {
  if (!hasPermission(s.actor, p['esign.request.create'])) throw new AccessDeniedError();
  const now = (deps.now ?? (() => new Date()))();
  if (input.signers.length === 0 || input.signers.length > MAX_SIGNERS) {
    throw new ValidationError('errors.esign.signerCount');
  }
  if (new Set(input.signers.map((signer) => signer.userId)).size !== input.signers.length) {
    throw new ValidationError('errors.esign.duplicateSigner');
  }
  if (input.signers.some((signer) => signer.roleLabel.trim().length < 2)) {
    throw new ValidationError('errors.esign.roleLabel');
  }
  if (input.expiresAt <= now) throw new ValidationError('errors.esign.expiryInPast');

  const { document } = await loadReadable(s, input.documentId);
  // Signing writes new versions of the document, so the sender must be able to change it, not
  // only read it (read access alone is not enough to start a signing request).
  if (
    !(await s.allows(documentsResource, documentPermissions['documents.document.upload'], document))
  ) {
    throw new AccessDeniedError();
  }
  if (document.status !== 'active') throw new ConflictError('errors.documents.notActive');
  const versionId = input.versionId ?? (await servedVersionId(s, document));
  const [base] = versionId
    ? await s.tx
        .select()
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.orgId, s.actor.orgId),
            eq(documentVersions.documentId, document.id),
            eq(documentVersions.id, versionId),
          ),
        )
    : [];
  if (!base || base.purgedAt) throw new NotFoundError('errors.documents.noVersion');
  if (base.mediaType !== 'application/pdf') throw new ValidationError('errors.esign.pdfOnly');

  const people = await s.tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        eq(users.status, 'active'),
        inArray(
          users.id,
          input.signers.map((signer) => signer.userId),
        ),
      ),
    );
  if (people.length !== input.signers.length)
    throw new ValidationError('errors.esign.unknownSigner');

  const [open] = await s.tx
    .select({ id: signingRequests.id })
    .from(signingRequests)
    .where(
      and(
        eq(signingRequests.orgId, s.actor.orgId),
        eq(signingRequests.documentId, document.id),
        eq(signingRequests.status, 'pending'),
      ),
    );
  if (open) throw new ConflictError('errors.esign.alreadyOpen');

  const [request] = await s.tx
    .insert(signingRequests)
    .values({
      orgId: s.actor.orgId,
      reference: reference(),
      documentId: document.id,
      baseVersionId: base.id,
      title: input.title ?? document.title,
      consentText: input.consentText ?? DEFAULT_CONSENT_TEXT,
      expiresAt: input.expiresAt,
      blockPlacement: input.blockPlacement ?? 'last_page',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.tx.insert(signingRequestSigners).values(
    input.signers.map((signer, index) => ({
      orgId: s.actor.orgId,
      requestId: request!.id,
      userId: signer.userId,
      orderNo: index + 1,
      roleLabel: signer.roleLabel.trim(),
      status: index === 0 ? ('pending' as const) : ('waiting' as const),
    })),
  );
  await s.audit({
    action: 'esign.request.create',
    entityType: AUDIT,
    entityId: request!.id,
    metadata: {
      reference: request!.reference,
      documentId: document.id,
      baseVersionId: base.id,
      baseSha256: base.sha256,
      signers: input.signers.map((signer, index) => ({ order: index + 1, userId: signer.userId })),
    },
  });
  await notifySafely(s, {
    event: esignEvents.pending,
    recipients: [input.signers[0]!.userId],
    vars: { documentTitle: request!.title, roleLabel: input.signers[0]!.roleLabel },
    link: { path: `/signing/${request!.id}` },
  });
  return request!;
}

async function lockRequest(s: ScopedSession, requestId: string): Promise<SigningRequestRow> {
  const [request] = await s.tx
    .select()
    .from(signingRequests)
    .where(and(eq(signingRequests.orgId, s.actor.orgId), eq(signingRequests.id, requestId)))
    .for('update');
  if (!request) throw new NotFoundError();
  return request;
}

async function signersOf(s: ScopedSession, requestId: string): Promise<SignerRow[]> {
  return s.tx
    .select()
    .from(signingRequestSigners)
    .where(
      and(
        eq(signingRequestSigners.orgId, s.actor.orgId),
        eq(signingRequestSigners.requestId, requestId),
      ),
    )
    .orderBy(asc(signingRequestSigners.orderNo));
}

/** Pending requests waiting for the current user's signature. */
export async function listMySigningTasks(
  s: ScopedSession,
  deps: DocumentDeps = {},
): Promise<{ request: SigningRequestRow; signer: SignerRow }[]> {
  const now = (deps.now ?? (() => new Date()))();
  const rows = await s.tx
    .select({ request: signingRequests, signer: signingRequestSigners })
    .from(signingRequestSigners)
    .innerJoin(signingRequests, eq(signingRequests.id, signingRequestSigners.requestId))
    .where(
      and(
        eq(signingRequestSigners.orgId, s.actor.orgId),
        eq(signingRequestSigners.userId, s.actor.userId ?? ''),
        eq(signingRequestSigners.status, 'pending'),
        eq(signingRequests.status, 'pending'),
      ),
    )
    .orderBy(asc(signingRequests.expiresAt));
  return rows.filter((row) => row.request.expiresAt > now);
}

export interface SigningRequestDetail {
  request: SigningRequestRow;
  signers: (SignerRow & { name: string })[];
  signatures: Pick<
    SignatureRow,
    'id' | 'signerUserId' | 'signedAt' | 'method' | 'versionAfterId'
  >[];
  /** What the current user may do. */
  can: { sign: boolean; decline: boolean; cancel: boolean };
}

/** A request is visible to its signers, its creator and holders of `esign.request.read`. */
export async function getSigningRequest(
  s: ScopedSession,
  requestId: string,
  deps: DocumentDeps = {},
): Promise<SigningRequestDetail> {
  const [request] = await s.tx
    .select()
    .from(signingRequests)
    .where(and(eq(signingRequests.orgId, s.actor.orgId), eq(signingRequests.id, requestId)));
  if (!request) throw new NotFoundError();
  const signers = await signersOf(s, requestId);
  const isSigner = signers.some((signer) => signer.userId === s.actor.userId);
  const isCreator = request.createdBy === s.actor.userId;
  if (!isSigner && !isCreator && !hasPermission(s.actor, p['esign.request.read'])) {
    throw new NotFoundError();
  }
  const names = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        inArray(
          users.id,
          signers.map((signer) => signer.userId),
        ),
      ),
    );
  const nameOf = new Map(names.map((row) => [row.id, row.name]));
  const done = await s.tx
    .select({
      id: signatures.id,
      signerUserId: signatures.signerUserId,
      signedAt: signatures.signedAt,
      method: signatures.method,
      versionAfterId: signatures.versionAfterId,
    })
    .from(signatures)
    .where(and(eq(signatures.orgId, s.actor.orgId), eq(signatures.requestId, requestId)))
    .orderBy(asc(signatures.signedAt));
  const now = (deps.now ?? (() => new Date()))();
  const open = request.status === 'pending' && request.expiresAt > now;
  const mine = signers.find((signer) => signer.userId === s.actor.userId);
  return {
    request,
    signers: signers.map((signer) => ({ ...signer, name: nameOf.get(signer.userId) ?? '' })),
    signatures: done,
    can: {
      sign: open && mine?.status === 'pending',
      decline: open && mine?.status === 'pending',
      cancel:
        request.status === 'pending' &&
        (isCreator || hasPermission(s.actor, p['esign.request.manage'])),
    },
  };
}

/** The version the next signer has to see: the latest produced so far, else the base. */
function versionToSign(request: SigningRequestRow): string {
  return request.resultVersionId ?? request.baseVersionId;
}

/**
 * Signed download link for a signer (or the creator) of the version in question. Signers need no
 * document permission: the signing request is their authority. Audited.
 */
export async function requestSigningDownload(
  s: ScopedSession,
  requestId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const detail = await getSigningRequest(s, requestId, deps);
  const isParty =
    detail.signers.some((signer) => signer.userId === s.actor.userId) ||
    detail.request.createdBy === s.actor.userId;
  if (!isParty) throw new AccessDeniedError();
  const [version] = await s.tx
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        eq(documentVersions.id, versionToSign(detail.request)),
      ),
    );
  if (!version || version.purgedAt) throw new NotFoundError('errors.documents.noVersion');
  await readVersionBytes(version, deps);
  const url = await (deps.store ?? getObjectStore()).presignGet(version.storageKey, {
    expiresInSeconds: 120,
    fileName: version.fileName,
    contentType: version.mediaType,
  });
  await s.audit({
    action: 'esign.document.view',
    entityType: AUDIT,
    entityId: requestId,
    metadata: { versionId: version.id, sha256: version.sha256 },
  });
  return { url, fileName: version.fileName };
}

export interface SignInput {
  requestId: string;
  method: 'typed' | 'drawn';
  typedName?: string;
  /** PNG bytes of a drawn signature, from the signature pad. */
  drawnPng?: Uint8Array;
  /** The signer must have accepted the consent sentence shown with the request. */
  consentAccepted: boolean;
}

function trusted(s: ScopedSession): ScopedSession {
  // The signer holds no document permission; the signing request authorises this one write.
  return new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());
}

/**
 * Signs as the current user. Fails unless the user is the next pending signer of an open request;
 * there is no way to name another signer. Produces the new signed version, appends the evidence,
 * moves the request on (next signer, completion) and audits everything.
 */
export async function signDocument(
  s: ScopedSession,
  input: SignInput,
  deps: DocumentDeps = {},
): Promise<{ request: SigningRequestRow; versionId: string; completed: boolean }> {
  const now = (deps.now ?? (() => new Date()))();
  const userId = s.actor.userId;
  if (!userId || !s.actor.active) throw new AccessDeniedError();
  if (input.consentAccepted !== true) throw new ValidationError('errors.esign.consentRequired');

  const request = await lockRequest(s, input.requestId);
  const signers = await signersOf(s, request.id);
  const mine = signers.find((signer) => signer.userId === userId);
  if (!mine) throw new NotFoundError();
  if (request.status !== 'pending') throw new ConflictError('errors.esign.closed');
  if (request.expiresAt <= now) throw new ConflictError('errors.esign.expired');
  if (mine.status === 'waiting') throw new ConflictError('errors.esign.notYourTurn');
  if (mine.status !== 'pending') throw new ConflictError('errors.esign.alreadyDecided');
  await assertSignatureMethodAccepted(s, input.method);

  let artefactSha: string;
  let typedName: string | null = null;
  let png: Buffer | null = null;
  if (input.method === 'typed') {
    typedName = (input.typedName ?? '').trim().replace(/\s+/g, ' ');
    if (
      typedName.length < 2 ||
      typedName.length > 80 ||
      /[<>]/.test(typedName) ||
      [...typedName].some((char) => char.charCodeAt(0) < 32)
    ) {
      throw new ValidationError('errors.esign.typedName');
    }
    artefactSha = createHash('sha256').update(typedName).digest('hex');
  } else {
    if (
      !input.drawnPng ||
      input.drawnPng.length > MAX_PNG_BYTES ||
      !contentMatchesMediaType(input.drawnPng, 'image/png')
    ) {
      throw new ValidationError('errors.esign.drawnSignature');
    }
    png = Buffer.from(input.drawnPng);
    artefactSha = sha256Hex(png);
  }

  const [signerUser] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, userId)));

  const [before] = await s.tx
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        eq(documentVersions.id, versionToSign(request)),
      ),
    );
  const [base] = await s.tx
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        eq(documentVersions.id, request.baseVersionId),
      ),
    );
  if (!before || !base) throw new NotFoundError('errors.documents.noVersion');
  // Both reads verify the stored hash: a tampered object cannot be signed over.
  await readVersionBytes(before, deps);
  const originalBytes = await readVersionBytes(base, deps);

  const previous = await s.tx
    .select()
    .from(signatures)
    .where(and(eq(signatures.orgId, s.actor.orgId), eq(signatures.requestId, request.id)))
    .orderBy(asc(signatures.signedAt));
  const nameRows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        inArray(
          users.id,
          signers.map((row) => row.userId),
        ),
      ),
    );
  const names = new Map(nameRows.map((row) => [row.id, row.name]));
  const orderOf = new Map(signers.map((row) => [row.id, row]));
  const entries: SignedEntry[] = [
    ...previous.map((row) => ({
      orderNo: orderOf.get(row.signerRowId)!.orderNo,
      signerUserId: row.signerUserId,
      signerName: names.get(row.signerUserId) ?? '',
      roleLabel: orderOf.get(row.signerRowId)!.roleLabel,
      method: row.method,
      typedName: row.typedName,
      png: row.artefactPng,
      artefactSha256: row.artefactSha256,
      signedAt: row.signedAt,
      ipAddress: row.ipAddress,
      docSha256Before: row.docSha256Before,
    })),
    {
      orderNo: mine.orderNo,
      signerUserId: userId,
      signerName: signerUser?.name ?? '',
      roleLabel: mine.roleLabel,
      method: input.method,
      typedName,
      png,
      artefactSha256: artefactSha,
      signedAt: now,
      ipAddress: s.actor.request?.ipAddress ?? null,
      docSha256Before: before.sha256,
    },
  ];
  const signedBytes = await buildSignedPdf(originalBytes, {
    reference: request.reference,
    title: request.title,
    originalSha256: base.sha256,
    consentText: request.consentText,
    placement: request.blockPlacement === 'own_page' ? 'own_page' : 'last_page',
    entries,
  });

  const [document] = await s.tx
    .select()
    .from(documents)
    .where(eq(documents.id, request.documentId));
  if (!document) throw new NotFoundError();
  const baseName = base.fileName.replace(/\.pdf$/i, '').replace(/-signed(-\d+)?$/, '');
  const stored = await storeDocument(
    trusted(s),
    {
      typeKey: await typeKeyOf(s, document.documentTypeId),
      documentId: document.id,
      ownerEntityType: document.ownerEntityType,
      ownerEntityId: document.ownerEntityId,
      title: document.title,
      fileName: `${baseName}-signed-${mine.orderNo}.pdf`,
      mediaType: 'application/pdf',
      bytes: signedBytes,
      source: 'signed',
    },
    deps,
  );

  await s.tx.insert(signatures).values({
    orgId: s.actor.orgId,
    requestId: request.id,
    signerRowId: mine.id,
    signerUserId: userId,
    signedAt: now,
    ipAddress: s.actor.request?.ipAddress ?? null,
    userAgent: s.actor.request?.userAgent ?? null,
    consentText: request.consentText,
    method: input.method,
    typedName,
    artefactPng: png,
    artefactSha256: artefactSha,
    versionBeforeId: before.id,
    docSha256Before: before.sha256,
    versionAfterId: stored.version.id,
    docSha256After: stored.version.sha256,
  });
  await s.tx
    .update(signingRequestSigners)
    .set({ status: 'signed', decidedAt: now })
    .where(eq(signingRequestSigners.id, mine.id));

  const next = signers.find((signer) => signer.orderNo === mine.orderNo + 1);
  let completed = false;
  let updated: SigningRequestRow | undefined;
  if (next) {
    await s.tx
      .update(signingRequestSigners)
      .set({ status: 'pending' })
      .where(eq(signingRequestSigners.id, next.id));
    [updated] = await s.tx
      .update(signingRequests)
      .set({ resultVersionId: stored.version.id, updatedBy: userId })
      .where(eq(signingRequests.id, request.id))
      .returning();
    await notifySafely(s, {
      event: esignEvents.pending,
      recipients: [next.userId],
      vars: { documentTitle: request.title, roleLabel: next.roleLabel },
      link: { path: `/signing/${request.id}` },
    });
  } else {
    completed = true;
    [updated] = await s.tx
      .update(signingRequests)
      .set({
        status: 'completed',
        completedAt: now,
        resultVersionId: stored.version.id,
        updatedBy: userId,
      })
      .where(eq(signingRequests.id, request.id))
      .returning();
    await notifySafely(s, {
      event: esignEvents.completed,
      recipients: [
        ...new Set([...signers.map((row) => row.userId), request.createdBy ?? '']),
      ].filter(Boolean),
      vars: { documentTitle: request.title, reference: request.reference },
      link: { entityType: 'documents.document', entityId: request.documentId },
    });
  }
  await s.audit({
    action: 'esign.sign',
    entityType: AUDIT,
    entityId: request.id,
    before: { status: request.status },
    after: { status: updated!.status },
    metadata: {
      reference: request.reference,
      signerUserId: userId,
      order: mine.orderNo,
      method: input.method,
      docSha256Before: before.sha256,
      docSha256After: stored.version.sha256,
      versionAfterId: stored.version.id,
      consentSha256: createHash('sha256').update(request.consentText).digest('hex'),
    },
  });
  return { request: updated!, versionId: stored.version.id, completed };
}

async function typeKeyOf(s: ScopedSession, documentTypeId: string): Promise<string> {
  const rows = await s.tx.execute<{ key: string }>(
    sql`select key from document_types where id = ${documentTypeId}::uuid and org_id = ${s.actor.orgId}::uuid`,
  );
  const key = rows.rows[0]?.key;
  if (!key) throw new NotFoundError('errors.documents.unknownType');
  return key;
}

/** The current signer declines with a reason; the request closes and later signers are cancelled. */
export async function declineSigning(
  s: ScopedSession,
  input: { requestId: string; reason: string },
  deps: DocumentDeps = {},
): Promise<SigningRequestRow> {
  const now = (deps.now ?? (() => new Date()))();
  if (input.reason.trim().length < 3) throw new ValidationError('errors.esign.reasonRequired');
  const request = await lockRequest(s, input.requestId);
  const signers = await signersOf(s, request.id);
  const mine = signers.find((signer) => signer.userId === s.actor.userId);
  if (!mine) throw new NotFoundError();
  if (request.status !== 'pending') throw new ConflictError('errors.esign.closed');
  if (mine.status !== 'pending') throw new ConflictError('errors.esign.notYourTurn');
  await s.tx
    .update(signingRequestSigners)
    .set({ status: 'declined', declineReason: input.reason.trim(), decidedAt: now })
    .where(eq(signingRequestSigners.id, mine.id));
  await s.tx
    .update(signingRequestSigners)
    .set({ status: 'cancelled', decidedAt: now })
    .where(
      and(
        eq(signingRequestSigners.requestId, request.id),
        inArray(signingRequestSigners.status, ['waiting', 'pending']),
      ),
    );
  const [updated] = await s.tx
    .update(signingRequests)
    .set({ status: 'declined', closedReason: input.reason.trim(), updatedBy: s.actor.userId })
    .where(eq(signingRequests.id, request.id))
    .returning();
  await s.audit({
    action: 'esign.decline',
    entityType: AUDIT,
    entityId: request.id,
    before: { status: 'pending' },
    after: { status: 'declined' },
    metadata: {
      reference: request.reference,
      signerUserId: s.actor.userId,
      order: mine.orderNo,
      reason: input.reason.trim(),
    },
  });
  await notifySafely(s, {
    event: esignEvents.declined,
    recipients: request.createdBy ? [request.createdBy] : [],
    vars: { documentTitle: request.title, roleLabel: mine.roleLabel },
    link: { path: `/signing/${request.id}` },
  });
  return updated!;
}

/** The creator (or `esign.request.manage`) cancels an open request. */
export async function cancelSigningRequest(
  s: ScopedSession,
  input: { requestId: string; reason: string },
  deps: DocumentDeps = {},
): Promise<SigningRequestRow> {
  const now = (deps.now ?? (() => new Date()))();
  if (input.reason.trim().length < 3) throw new ValidationError('errors.esign.reasonRequired');
  const request = await lockRequest(s, input.requestId);
  if (request.createdBy !== s.actor.userId && !hasPermission(s.actor, p['esign.request.manage'])) {
    throw new NotFoundError();
  }
  if (request.status !== 'pending') throw new ConflictError('errors.esign.closed');
  await s.tx
    .update(signingRequestSigners)
    .set({ status: 'cancelled', decidedAt: now })
    .where(
      and(
        eq(signingRequestSigners.requestId, request.id),
        inArray(signingRequestSigners.status, ['waiting', 'pending']),
      ),
    );
  const [updated] = await s.tx
    .update(signingRequests)
    .set({ status: 'cancelled', closedReason: input.reason.trim(), updatedBy: s.actor.userId })
    .where(eq(signingRequests.id, request.id))
    .returning();
  await s.audit({
    action: 'esign.cancel',
    entityType: AUDIT,
    entityId: request.id,
    before: { status: 'pending' },
    after: { status: 'cancelled' },
    metadata: { reference: request.reference, reason: input.reason.trim() },
  });
  return updated!;
}

/** Closes open requests past their expiry (job). Idempotent. */
export async function runEsignExpirySweep(
  db: Database,
  options: { now?: Date } = {},
): Promise<{ expired: number }> {
  const now = options.now ?? new Date();
  let expired = 0;
  const orgRows = await db.select({ id: orgs.id }).from(orgs);
  for (const org of orgRows) {
    await withScope(db, systemActor(org.id), async (s) => {
      const due = await s.tx
        .select()
        .from(signingRequests)
        .where(
          and(
            eq(signingRequests.orgId, org.id),
            eq(signingRequests.status, 'pending'),
            lte(signingRequests.expiresAt, now),
          ),
        )
        .for('update');
      for (const request of due) {
        await s.tx
          .update(signingRequestSigners)
          .set({ status: 'expired', decidedAt: now })
          .where(
            and(
              eq(signingRequestSigners.requestId, request.id),
              inArray(signingRequestSigners.status, ['waiting', 'pending']),
            ),
          );
        await s.tx
          .update(signingRequests)
          .set({ status: 'expired', closedReason: 'expired' })
          .where(eq(signingRequests.id, request.id));
        await s.audit({
          action: 'esign.expire',
          entityType: AUDIT,
          entityId: request.id,
          before: { status: 'pending' },
          after: { status: 'expired' },
          metadata: { reference: request.reference },
        });
        await notifySafely(s, {
          event: esignEvents.expired,
          recipients: request.createdBy ? [request.createdBy] : [],
          vars: { documentTitle: request.title },
          link: { path: `/signing/${request.id}` },
        });
        expired += 1;
      }
    });
  }
  return { expired };
}

// ---------------------------------------------------------------------------------------------
// Verification

export interface VerifyCheck {
  id: string;
  ok: boolean;
}

export interface VerifyResult {
  intact: boolean;
  reference: string | null;
  signers: { order: number; userId: string; signedAt: Date }[];
  checks: VerifyCheck[];
}

/**
 * Recomputes hashes and compares them with the evidence. Pass `bytes` to check a file someone
 * holds (for example a download) against the recorded version; otherwise the stored object is read.
 * The result lists every check; `intact` is true only if all pass.
 */
export async function verifySignedDocument(
  s: ScopedSession,
  input: { documentId: string; versionId?: string; bytes?: Uint8Array },
  deps: DocumentDeps = {},
): Promise<VerifyResult> {
  const { document } = await loadReadable(s, input.documentId);
  const versionId = input.versionId ?? (await servedVersionId(s, document));
  const [version] = versionId
    ? await s.tx
        .select()
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.orgId, s.actor.orgId),
            eq(documentVersions.documentId, document.id),
            eq(documentVersions.id, versionId),
          ),
        )
    : [];
  const checks: VerifyCheck[] = [];
  const result: VerifyResult = { intact: false, reference: null, signers: [], checks };
  if (!version || version.source !== 'signed') {
    checks.push({ id: 'is_signed_version', ok: false });
    return result;
  }
  checks.push({ id: 'is_signed_version', ok: true });

  const [lastSignature] = await s.tx
    .select()
    .from(signatures)
    .where(and(eq(signatures.orgId, s.actor.orgId), eq(signatures.versionAfterId, version.id)));
  if (!lastSignature) {
    checks.push({ id: 'signature_record', ok: false });
    return result;
  }
  const [request] = await s.tx
    .select()
    .from(signingRequests)
    .where(eq(signingRequests.id, lastSignature.requestId));
  const all = await s.tx
    .select()
    .from(signatures)
    .where(
      and(eq(signatures.orgId, s.actor.orgId), eq(signatures.requestId, lastSignature.requestId)),
    )
    .orderBy(asc(signatures.signedAt));
  const upTo = all.slice(0, all.findIndex((row) => row.id === lastSignature.id) + 1);
  const signerRows = await signersOf(s, request!.id);
  result.reference = request!.reference;
  result.signers = upTo.map((row) => ({
    order: signerRows.find((signer) => signer.id === row.signerRowId)?.orderNo ?? 0,
    userId: row.signerUserId,
    signedAt: row.signedAt,
  }));

  // 1. The bytes in question hash to what was recorded when the version was created.
  let bytes: Uint8Array;
  if (input.bytes) {
    bytes = input.bytes;
  } else {
    const stored = await (deps.store ?? getObjectStore()).get(version.storageKey);
    bytes = stored ?? new Uint8Array();
  }
  checks.push({
    id: 'content_hash',
    ok: bytes.length === version.sizeBytes && sha256Hex(bytes) === version.sha256,
  });
  checks.push({
    id: 'content_hash_matches_signature',
    ok: sha256Hex(bytes) === lastSignature.docSha256After,
  });

  // 2. The chain of versions: each signature saw the version the previous one produced.
  const versionIds = [...new Set(upTo.flatMap((row) => [row.versionBeforeId, row.versionAfterId]))];
  const versionRows = await s.tx
    .select()
    .from(documentVersions)
    .where(
      and(eq(documentVersions.orgId, s.actor.orgId), inArray(documentVersions.id, versionIds)),
    );
  const byId = new Map<string, DocumentVersionRow>(versionRows.map((row) => [row.id, row]));
  let chainOk = upTo[0]?.versionBeforeId === request!.baseVersionId;
  upTo.forEach((row, index) => {
    const beforeRow = byId.get(row.versionBeforeId);
    const afterRow = byId.get(row.versionAfterId);
    if (!beforeRow || !afterRow) chainOk = false;
    else if (beforeRow.sha256 !== row.docSha256Before || afterRow.sha256 !== row.docSha256After)
      chainOk = false;
    if (index > 0 && row.versionBeforeId !== upTo[index - 1]!.versionAfterId) chainOk = false;
  });
  checks.push({ id: 'version_chain', ok: chainOk });

  // 3. The original (before any signature) is still what the first signer saw.
  const [base] = await s.tx
    .select()
    .from(documentVersions)
    .where(eq(documentVersions.id, request!.baseVersionId));
  let baseOk = false;
  if (base && !base.purgedAt) {
    try {
      await readVersionBytes(base, deps);
      baseOk = true;
    } catch {
      baseOk = false;
    }
  }
  checks.push({ id: 'original_intact', ok: baseOk });

  // 4. Signature artefacts match their recorded hashes.
  checks.push({
    id: 'signature_artefacts',
    ok: upTo.every((row) =>
      row.method === 'typed'
        ? createHash('sha256')
            .update(row.typedName ?? '')
            .digest('hex') === row.artefactSha256
        : row.artefactPng !== null && sha256Hex(row.artefactPng) === row.artefactSha256,
    ),
  });

  // 5. The manifest inside the PDF agrees with the records.
  const manifest = await readManifest(bytes);
  checks.push({
    id: 'manifest',
    ok:
      manifest !== null &&
      manifest.reference === request!.reference &&
      manifest.originalSha256 === base?.sha256 &&
      manifest.signatures.length === upTo.length &&
      manifest.signatures.every(
        (entry, index) =>
          entry.userId === upTo[index]!.signerUserId &&
          entry.before === upTo[index]!.docSha256Before &&
          entry.artefact === upTo[index]!.artefactSha256,
      ),
  });

  result.intact = checks.every((check) => check.ok);
  return result;
}
