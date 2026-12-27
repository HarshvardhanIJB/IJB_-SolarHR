import { z } from 'zod';
import { and, asc, desc, eq } from '@solarhr/db/orm';
import {
  absenceDeliveries,
  absenceDispatches,
  absenceEnquiries,
  users,
  type AbsenceCaseRow,
} from '@solarhr/db';
import { ConflictError, type ScopedSession, ValidationError } from '@solarhr/core';
import type { DocumentDeps } from '@solarhr/core/documents';
import { ABSENCE_AUDIT, ABSENCE_ENQUIRY_SEAL } from '../constants';
import { orgToday, requireUser, sealJson, trustedSession } from '../context';
import { offboardingPermissions as p } from '../permissions';
import { countsAsNotice } from '../pure/absence';
import { isIsoDate } from '../pure/dates';
import { completed } from './notices';
import { absenceEvent, actOn, opened } from './shared';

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
  // Nor before the first notice was served: the enquiry is into what the notices asked.
  const served = await firstServedOn(s, row.id);
  if (input.heldOn > today || !served || input.heldOn < served)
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

/** The day of the first sending that counts and did not come back undelivered. */
async function firstServedOn(s: ScopedSession, caseId: string): Promise<string | null> {
  const t = trustedSession(s);
  const sent = await t.tx
    .select({
      id: absenceDispatches.id,
      channel: absenceDispatches.channel,
      sentOn: absenceDispatches.sentOn,
    })
    .from(absenceDispatches)
    .where(and(eq(absenceDispatches.orgId, s.actor.orgId), eq(absenceDispatches.caseId, caseId)))
    .orderBy(asc(absenceDispatches.sentOn));
  const back = new Set(
    (
      await t.tx
        .select({ dispatchId: absenceDeliveries.dispatchId })
        .from(absenceDeliveries)
        .where(
          and(
            eq(absenceDeliveries.orgId, s.actor.orgId),
            eq(absenceDeliveries.caseId, caseId),
            eq(absenceDeliveries.outcome, 'returned'),
          ),
        )
    ).map((r) => r.dispatchId),
  );
  return sent.find((d) => countsAsNotice(d.channel) && !back.has(d.id))?.sentOn ?? null;
}

/** Whether this user recorded an enquiry on the case: they are not the one to decide on it. */
export async function recordedEnquiry(
  s: ScopedSession,
  caseId: string,
  userId: string | null,
): Promise<boolean> {
  if (!userId) return false;
  const [found] = await trustedSession(s)
    .tx.select({ id: absenceEnquiries.id })
    .from(absenceEnquiries)
    .where(
      and(
        eq(absenceEnquiries.orgId, s.actor.orgId),
        eq(absenceEnquiries.caseId, caseId),
        eq(absenceEnquiries.recordedBy, userId),
      ),
    )
    .limit(1);
  return !!found;
}

export interface EnquiryView {
  heldOn: string;
  heldBy: string;
  attended: boolean;
  /** Null: they gave no response, unless it is the recorded one that cannot be read. */
  response: string | null;
  responseUnreadable: boolean;
  /** Null: what was recorded cannot be read. */
  finding: string | null;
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
  // One that cannot be opened is said as such, and never blanks the rest of the page.
  const response =
    e.responseEnc === null ? null : await opened(s, ABSENCE_ENQUIRY_SEAL, e.responseEnc, e.id);
  return {
    heldOn: e.heldOn,
    heldBy: e.heldBy,
    attended: e.attended,
    response,
    responseUnreadable: e.responseEnc !== null && response === null,
    finding: await opened(s, ABSENCE_ENQUIRY_SEAL, e.findingEnc, e.id),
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
