import type { ScopedSession } from '@solarhr/core';
import { listDocumentSignatures, type SignatureEvidence } from '@solarhr/core/esign';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  documentVersions,
  onboardingForms,
  onboardingItems,
  onboardingKitRenders,
  onboardingKitStates,
  users,
} from '@solarhr/db';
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
    const signedAt = row.form.signedAt ?? row.form.createdAt;
    // A check made before this sheet was filed says nothing about it.
    const checked =
      row.itemStatus === 'accepted' && row.decidedAt !== null && row.decidedAt >= signedAt;
    out.push({
      reference: null,
      documentTitle: held.document.title,
      signerName: personName,
      roleLabel: null,
      method: 'paper',
      signedAt,
      filedByName: await nameOf(s, row.form.paperRecordedBy),
      scanSha256: version?.sha256 ?? null,
      verifiedByName: checked ? await nameOf(s, row.decidedBy) : null,
      verifiedAt: checked ? row.decidedAt : null,
    });
  }
  const scans = await s.tx
    .select({
      render: onboardingKitRenders,
      verifiedAt: onboardingKitStates.verifiedAt,
      verifiedBy: onboardingKitStates.verifiedBy,
    })
    .from(onboardingKitRenders)
    .leftJoin(
      onboardingKitStates,
      and(
        eq(onboardingKitStates.caseId, onboardingKitRenders.caseId),
        eq(onboardingKitStates.formCode, onboardingKitRenders.formCode),
      ),
    )
    .where(
      and(
        eq(onboardingKitRenders.orgId, s.actor.orgId),
        eq(onboardingKitRenders.documentId, held.document.id),
        eq(onboardingKitRenders.signState, 'paper'),
      ),
    )
    .orderBy(asc(onboardingKitRenders.createdAt));
  for (const scan of scans) {
    const signedAt = scan.render.signedAt ?? scan.render.createdAt;
    // An exit return is filed after the form was checked: that tick never saw it.
    const checked = scan.verifiedAt !== null && scan.verifiedAt >= signedAt;
    out.push({
      reference: null,
      documentTitle: scan.render.title,
      // A return line filed by itself is signed by whoever the sheet names.
      signerName: scan.render.signedName || 'As named on the sheet',
      roleLabel: null,
      method: 'paper',
      signedAt,
      filedByName: await nameOf(s, scan.render.recordedBy),
      scanSha256: version?.sha256 ?? null,
      verifiedByName: checked ? await nameOf(s, scan.verifiedBy) : null,
      verifiedAt: checked ? scan.verifiedAt : null,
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
