import { z } from 'zod';
import { and, desc, eq } from '@solarhr/db/orm';
import { absenceEnquiries, users, type AbsenceCaseRow } from '@solarhr/db';
import { ConflictError, type ScopedSession, ValidationError } from '@solarhr/core';
import type { DocumentDeps } from '@solarhr/core/documents';
import { ABSENCE_AUDIT, ABSENCE_ENQUIRY_SEAL } from '../constants';
import { orgToday, requireUser, sealJson, trustedSession, unsealJson } from '../context';
import { offboardingPermissions as p } from '../permissions';
import { isIsoDate } from '../pure/dates';
import { completed } from './notices';
import { absenceEvent, actOn } from './shared';

/*
 * The domestic enquiry of a case, where the policy the case opened under asks for one before
 * services end for abandonment. A person records what was held, what was answered and what was
 * found; the product only insists that it is on record, and decides nothing from it.
 */

const date = z.string().refine(isIsoDate);

export const recordEnquiryInput = z.object({
  caseId: z.uuid(),
  heldOn: date,
  heldBy: z.string().trim().min(3).max(120),
  attended: z.boolean(),
  /** Null: the person gave no response. */
  response: z.string().trim().min(1).max(4000).nullable(),
  finding: z.string().trim().min(5).max(4000),
  /** The completed upload of the record of the enquiry. */
  uploadId: z.uuid(),
  chargeSheet: z.object({ uploadId: z.uuid(), datedOn: date }).nullish(),
});

export async function recordEnquiry(
  s: ScopedSession,
  raw: z.input<typeof recordEnquiryInput>,
  deps: DocumentDeps = {},
): Promise<void> {
  const input = recordEnquiryInput.parse(raw);
  const userId = requireUser(s);
  const row = await actOn(s, input.caseId, p['offboarding.absence.decide']);
  // Not while a proposal waits: what its approver reads does not change under them.
  if (row.stage !== 'open') throw new ConflictError('errors.offboarding.absenceNotOpen');
  if (row.terms.enquiry !== 'required') throw new ConflictError('errors.offboarding.noEnquiryStep');
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.heldOn > today || input.heldOn < row.absentFrom)
    throw new ValidationError('errors.offboarding.badEnquiryDate');
  const charge = input.chargeSheet ?? null;
  if (charge && (charge.datedOn > input.heldOn || charge.datedOn < row.absentFrom))
    throw new ValidationError('errors.offboarding.badChargeSheetDate');
  const file = await completed(s, row, input.uploadId, false, deps);
  const chargeFile = charge ? await completed(s, row, charge.uploadId, false, deps) : null;
  await trustedSession(s)
    .tx.insert(absenceEnquiries)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      heldOn: input.heldOn,
      heldBy: input.heldBy,
      attended: input.attended,
      responseEnc:
        input.response === null ? null : await sealJson(s, ABSENCE_ENQUIRY_SEAL, input.response),
      findingEnc: await sealJson(s, ABSENCE_ENQUIRY_SEAL, input.finding),
      ...file,
      chargeSheetDocumentId: chargeFile?.documentId ?? null,
      chargeSheetVersionId: chargeFile?.versionId ?? null,
      chargeSheetOn: charge?.datedOn ?? null,
      recordedBy: userId,
    });
  await absenceEvent(s, row, 'enquiry_recorded', { documentId: file.documentId });
  if (chargeFile)
    await absenceEvent(s, row, 'charge_sheet_filed', { documentId: chargeFile.documentId });
  await s.audit({
    action: 'offboarding.absence.enquiry_recorded',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: {
      heldOn: input.heldOn,
      attended: input.attended,
      responded: input.response !== null,
      chargeSheetOn: charge?.datedOn ?? undefined,
    },
  });
}

export interface EnquiryView {
  heldOn: string;
  heldBy: string;
  attended: boolean;
  /** Null: they gave no response. */
  response: string | null;
  finding: string;
  documentId: string;
  versionId: string;
  chargeSheet: { documentId: string; versionId: string; datedOn: string } | null;
  recordedBy: string | null;
}

/** The enquiry that stands on a case, or null. The caller has checked who may read the case. */
export async function enquiryOf(
  s: ScopedSession,
  row: Pick<AbsenceCaseRow, 'id'>,
): Promise<EnquiryView | null> {
  const t = trustedSession(s);
  const [found] = await t.tx
    .select({ e: absenceEnquiries, by: users.name })
    .from(absenceEnquiries)
    .leftJoin(users, eq(users.id, absenceEnquiries.recordedBy))
    .where(and(eq(absenceEnquiries.orgId, s.actor.orgId), eq(absenceEnquiries.caseId, row.id)))
    .orderBy(desc(absenceEnquiries.createdAt))
    .limit(1);
  if (!found) return null;
  const { e } = found;
  return {
    heldOn: e.heldOn,
    heldBy: e.heldBy,
    attended: e.attended,
    response:
      e.responseEnc === null
        ? null
        : await unsealJson<string>(s, ABSENCE_ENQUIRY_SEAL, e.responseEnc),
    finding: await unsealJson<string>(s, ABSENCE_ENQUIRY_SEAL, e.findingEnc),
    documentId: e.documentId,
    versionId: e.versionId,
    chargeSheet:
      e.chargeSheetDocumentId && e.chargeSheetVersionId && e.chargeSheetOn
        ? {
            documentId: e.chargeSheetDocumentId,
            versionId: e.chargeSheetVersionId,
            datedOn: e.chargeSheetOn,
          }
        : null,
    recordedBy: found.by,
  };
}
