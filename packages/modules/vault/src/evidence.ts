import type { ScopedSession } from '@solarhr/core';
import { listDocumentSignatures, type SignatureEvidence } from '@solarhr/core/esign';
import { and, asc, eq } from '@solarhr/db/orm';
import { documentVersions, onboardingForms, onboardingItems, users } from '@solarhr/db';
import type { HeldDocument } from './collect';

/*
 * The signatures on one held document: the electronic ones core recorded, and a form HR filed as
 * signed on paper (who filed it, when, the scan's hash, who checked it).
 */

export async function nameOf(s: ScopedSession, userId: string | null): Promise<string> {
  if (!userId) return '';
  const [row] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, userId)));
  return row?.name ?? '';
}

/** Forms HR recorded as signed on paper: who filed, when, the scan's hash and who checked it. */
async function paperEvidence(
  s: ScopedSession,
  personName: string,
  held: HeldDocument,
): Promise<SignatureEvidence[]> {
  const rows = await s.tx
    .select({
      form: onboardingForms,
      itemStatus: onboardingItems.status,
      decidedBy: onboardingItems.decidedBy,
      decidedAt: onboardingItems.decidedAt,
    })
    .from(onboardingForms)
    .innerJoin(onboardingItems, eq(onboardingItems.id, onboardingForms.itemId))
    .where(
      and(
        eq(onboardingForms.orgId, s.actor.orgId),
        eq(onboardingForms.documentId, held.document.id),
        eq(onboardingForms.signState, 'paper'),
      ),
    )
    .orderBy(asc(onboardingForms.createdAt));
  const [version] = await s.tx
    .select({ sha256: documentVersions.sha256 })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        eq(documentVersions.id, held.document.currentVersionId!),
      ),
    );
  const out: SignatureEvidence[] = [];
  for (const row of rows) {
    const checked = row.itemStatus === 'accepted';
    out.push({
      reference: null,
      documentTitle: held.document.title,
      signerName: personName,
      roleLabel: null,
      method: 'paper',
      signedAt: row.form.signedAt ?? row.form.createdAt,
      filedByName: await nameOf(s, row.form.paperRecordedBy),
      scanSha256: version?.sha256 ?? null,
      verifiedByName: checked ? await nameOf(s, row.decidedBy) : null,
      verifiedAt: checked ? row.decidedAt : null,
    });
  }
  return out;
}

/** Needs read access to the document, as core's own list of its signatures does. */
export async function evidenceOf(
  s: ScopedSession,
  personName: string,
  held: HeldDocument,
): Promise<SignatureEvidence[]> {
  const electronic = (await listDocumentSignatures(s, held.document.id)).map((r) => r.evidence);
  if (!held.onPaper) return electronic;
  return [...electronic, ...(await paperEvidence(s, personName, held))];
}
