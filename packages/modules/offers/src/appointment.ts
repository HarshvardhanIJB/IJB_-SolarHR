import { z } from 'zod';
import { and, desc, eq } from '@solarhr/db/orm';
import { appointmentLetters } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { AUDIT, offersPermissions as p } from './permissions';
import { requirePermission, requireStaff, sessionToday, trustedSession } from './context';
import { isIsoDate } from './state';
import { addEvent, loadOfferByApplication, loadOfferRow } from './views';

/*
 * The appointment letter (OFR-07). Joining calls `issueAppointmentLetter` once the person has joined;
 * the letter takes the agreed terms from the accepted offer and a few facts joining supplies (the
 * employee code, the reporting line). The worker makes the PDF, like the offer letter.
 */

export const appointmentInput = z.strictObject({
  applicationId: z.uuid(),
  employeeCode: z.string().trim().min(1).max(40).nullish(),
  reportingTo: z.string().trim().min(1).max(120).nullish(),
  issueDate: z.string().nullish(),
});
export type AppointmentInput = z.input<typeof appointmentInput>;

export interface AppointmentView {
  id: string;
  status: string;
  issueDate: string;
  hasDocument: boolean;
}

/** Queues the appointment letter of an accepted offer. Needs `offers.appointment.issue` in scope. */
export async function issueAppointmentLetter(
  s: ScopedSession,
  raw: AppointmentInput,
): Promise<{ id: string }> {
  const userId = requireStaff(s);
  requirePermission(s, p['offers.appointment.issue']);
  const parsed = appointmentInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.offers.invalidAppointment');
  const input = parsed.data;
  if (input.issueDate && !isIsoDate(input.issueDate))
    throw new ValidationError('errors.offers.badDate');
  const offer = await loadOfferByApplication(
    s,
    input.applicationId,
    p['offers.appointment.issue'],
    {
      lock: true,
    },
  );
  if (!offer) throw new NotFoundError();
  if (offer.state !== 'accepted' || !offer.acceptedVersionId)
    throw new ConflictError('errors.offers.notAccepted');
  const params: Record<string, string> = {};
  if (input.employeeCode) params.employeeCode = input.employeeCode;
  if (input.reportingTo) params.reportingTo = input.reportingTo;
  const [row] = await s.tx
    .insert(appointmentLetters)
    .values({
      orgId: s.actor.orgId,
      offerId: offer.id,
      versionId: offer.acceptedVersionId,
      status: 'queued',
      params,
      issueDate: input.issueDate ?? (await sessionToday(s)),
      issuedBy: userId,
    })
    .returning({ id: appointmentLetters.id });
  await addEvent(s, {
    offerId: offer.id,
    versionId: offer.acceptedVersionId,
    kind: 'appointment_requested',
  });
  await s.audit({
    action: 'offers.appointment.issue',
    entityType: AUDIT.appointment,
    entityId: row!.id,
    metadata: { offerId: offer.id },
  });
  return { id: row!.id };
}

export async function listAppointmentLetters(
  s: ScopedSession,
  offerId: string,
): Promise<AppointmentView[]> {
  requirePermission(s, p['offers.offer.read']);
  const offer = await loadOfferRow(s, offerId, p['offers.offer.read']);
  const rows = await s.tx
    .select()
    .from(appointmentLetters)
    .where(
      and(eq(appointmentLetters.orgId, s.actor.orgId), eq(appointmentLetters.offerId, offer.id)),
    )
    .orderBy(desc(appointmentLetters.createdAt));
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    issueDate: r.issueDate,
    hasDocument: r.documentId !== null,
  }));
}

/** A short-lived link to an appointment letter, for staff who may issue it. Audited on the offer. */
export async function getAppointmentLetterLink(
  s: ScopedSession,
  letterId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  requireStaff(s);
  requirePermission(s, p['offers.appointment.issue']);
  const [row] = await s.tx
    .select()
    .from(appointmentLetters)
    .where(and(eq(appointmentLetters.orgId, s.actor.orgId), eq(appointmentLetters.id, letterId)));
  if (!row?.documentId) throw new NotFoundError();
  const offer = await loadOfferRow(s, row.offerId, p['offers.appointment.issue']);
  await s.audit({
    action: 'reveal',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: { field: 'appointmentLetter', kind: 'salary', reason: 'view letter' },
  });
  await addEvent(s, { offerId: offer.id, kind: 'appointment_viewed' });
  const download = await requestDownload(trustedSession(s), row.documentId, {}, deps);
  return { url: download.url, fileName: download.fileName };
}
