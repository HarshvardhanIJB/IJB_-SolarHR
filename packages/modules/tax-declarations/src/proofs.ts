import { and, eq } from '@solarhr/db/orm';
import { taxProofs } from '@solarhr/db';
import { ConflictError, NotFoundError, hasPermission, type ScopedSession } from '@solarhr/core';
import {
  completeUpload,
  requestDownload,
  requestUpload,
  type DocumentDeps,
  type UploadTicket,
} from '@solarhr/core/documents';
import { z } from 'zod';
import { AUDIT, PROOF_ACCESS, PROOF_OWNER, PROOF_TYPE } from './constants';
import { delegated, ownPerson, requireOther, today } from './context';
import { inForceOf, requireYear, yearStateOf } from './declarations';
import { itemsOf, latestDecisions, proofsOf } from './items';

/*
 * Proofs are restricted documents no generic route can open: the employee adds them to an item of
 * their declaration in the proof window, and only they and a payroll verifier read one, each read
 * audited. Scan or phone photo, or a PDF.
 */

export const proofUploadInput = z.strictObject({
  taxYear: z.string().min(1).max(20),
  itemKey: z.string().min(1).max(80),
  fileName: z.string().trim().min(1).max(160),
  mediaType: z.string().min(1).max(120),
  sizeBytes: z.number().int().positive(),
});

const FILE_GRANTS = [
  PROOF_ACCESS,
  'documents.document.upload',
  'documents.document.read',
  'documents.sensitive.read',
] as const;

/** The declaration item a proof is for, when the person may add one today. */
async function ownItem(s: ScopedSession, taxYear: string, itemKey: string) {
  const me = await ownPerson(s);
  const rules = await requireYear(s, taxYear);
  const state = await yearStateOf(s, me.personId, rules, await today(s));
  if (!state.proofsOpen) throw new ConflictError('errors.tax.proofsClosed');
  const inForce = await inForceOf(s, me.personId, rules);
  if (!inForce || !itemsOf(inForce.data).some((i) => i.key === itemKey))
    throw new NotFoundError('errors.tax.noSuchItem');
  return { me, rules };
}

export async function requestProofUpload(
  s: ScopedSession,
  input: z.infer<typeof proofUploadInput>,
  deps: DocumentDeps = {},
): Promise<UploadTicket> {
  const value = proofUploadInput.parse(input);
  const { me, rules } = await ownItem(s, value.taxYear, value.itemKey);
  return requestUpload(
    delegated(s, FILE_GRANTS),
    {
      typeKey: PROOF_TYPE,
      ownerEntityType: PROOF_OWNER,
      ownerEntityId: me.personId,
      subjectUserId: me.userId,
      // The title says nothing of what the paper shows.
      title: `Tax proof ${rules.label}`,
      fileName: value.fileName,
      mediaType: value.mediaType,
      sizeBytes: value.sizeBytes,
    },
    deps,
  );
}

export type ProofResult =
  { status: 'completed'; id: string } | { status: 'rejected'; code: string };

export async function completeProofUpload(
  s: ScopedSession,
  input: { taxYear: string; itemKey: string; intentId: string },
  deps: DocumentDeps = {},
): Promise<ProofResult> {
  const { me, rules } = await ownItem(s, input.taxYear, input.itemKey);
  const result = await completeUpload(delegated(s, FILE_GRANTS), input.intentId, deps);
  if (result.status !== 'completed') return result;
  if (
    result.document.ownerEntityType !== PROOF_OWNER ||
    result.document.ownerEntityId !== me.personId
  )
    throw new NotFoundError();
  const [row] = await s.tx
    .insert(taxProofs)
    .values({
      orgId: s.actor.orgId,
      personId: me.personId,
      taxYear: rules.label,
      itemKey: input.itemKey,
      documentId: result.document.id,
      uploadedBy: me.userId,
    })
    .returning({ id: taxProofs.id });
  await s.audit({
    action: 'create',
    entityType: AUDIT.proof,
    entityId: row!.id,
    metadata: { taxYear: rules.label },
  });
  return { status: 'completed', id: row!.id };
}

/** Takes back a proof payroll has not looked at yet. */
export async function withdrawProof(s: ScopedSession, input: { proofId: string }): Promise<void> {
  const me = await ownPerson(s);
  const [proof] = await s.tx
    .select()
    .from(taxProofs)
    .where(
      and(
        eq(taxProofs.orgId, s.actor.orgId),
        eq(taxProofs.id, input.proofId),
        eq(taxProofs.personId, me.personId),
      ),
    );
  if (!proof || proof.removedAt) throw new NotFoundError();
  const decision = (await latestDecisions(s, [me.personId], proof.taxYear))
    .get(me.personId)
    ?.get(proof.itemKey);
  if (decision?.proofIds.includes(proof.id)) throw new ConflictError('errors.tax.proofSeen');
  await s.tx.update(taxProofs).set({ removedAt: new Date() }).where(eq(taxProofs.id, proof.id));
  await s.audit({
    action: 'withdraw',
    entityType: AUDIT.proof,
    entityId: proof.id,
    metadata: { taxYear: proof.taxYear },
  });
}

/** A short-lived link to one proof: the person it is about, or a payroll verifier. Audited. */
export async function openProof(
  s: ScopedSession,
  input: { proofId: string },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const [proof] = await s.tx
    .select()
    .from(taxProofs)
    .where(and(eq(taxProofs.orgId, s.actor.orgId), eq(taxProofs.id, input.proofId)));
  // Row-level security already hides another person's proof from everyone but a verifier.
  if (!proof) throw new NotFoundError();
  const own = hasPermission(s.actor, 'tax.declaration.own')
    ? (await ownPerson(s).catch(() => null))?.personId === proof.personId
    : false;
  if (!own) await requireOther(s, proof.personId, 'tax.declaration.verify');
  const uploaded = (await proofsOf(s, [proof.personId], proof.taxYear))
    .get(proof.personId)
    ?.get(proof.itemKey)
    ?.find((p) => p.id === proof.id);
  if (!uploaded) throw new NotFoundError();
  const link = await requestDownload(
    delegated(s, FILE_GRANTS),
    proof.documentId,
    { versionId: uploaded.versionId },
    deps,
  );
  return { url: link.url, fileName: link.fileName };
}
