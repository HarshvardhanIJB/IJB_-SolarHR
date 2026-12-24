import { eq } from '@solarhr/db/orm';
import { joiningReports, locations, orgs } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { requestDownload, storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import {
  cancelSigningRequest,
  createSigningRequest,
  requestSigningDownload,
  signDocument,
} from '@solarhr/core/esign';
import { z } from 'zod';
import {
  addEvent,
  auditJoining,
  orgName,
  requireStaff,
  sessionToday,
  staffJoining,
  trustedSession,
  userNames,
  delegated,
  type JoiningRow,
} from './context';
import { joinerAccess, SIGNING_GRANTS } from './joiner';
import { instantInZone, isClockTime } from './logic';
import { managerForSeat, personNames } from './lookup';
import { joiningEvents, notifyQuietly, STAFF_LINKS } from './notify';
import { simplePdf } from './pdf';
import { DOCUMENT_TYPES, PERSON_OWNER_TYPE, joiningPermissions as p } from './permissions';
import { loadSettings } from './settings';

/*
 * The joining report (ONB-09): the actual date and time the joiner reported, the place and the
 * reporting manager. HR records it, which makes a short PDF; the joiner signs it with core's
 * e-signature; a different person at HR confirms it. The actual joining date of the conversion is
 * the date reported here.
 */

export type ReportRow = typeof joiningReports.$inferSelect;

export const reportInput = z.strictObject({
  /** The day the joiner reported (the organisation's calendar), never in the future. */
  reportedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reportedTime: z.string().refine(isClockTime),
  place: z.string().trim().min(2).max(200),
});
export type ReportInput = z.input<typeof reportInput>;

export interface ReportView {
  recorded: boolean;
  reportedDate: string | null;
  reportedTime: string | null;
  place: string | null;
  managerName: string | null;
  signed: boolean;
  signedAt: string | null;
  confirmed: boolean;
  confirmedByName: string | null;
  confirmedAt: string | null;
  recordedByName: string | null;
  /** The viewer recorded it themself, so another person has to confirm. */
  recordedByViewer: boolean;
}

export async function reportOf(
  ex: ScopedSession['tx'],
  joiningId: string,
): Promise<ReportRow | null> {
  const [row] = await ex
    .select()
    .from(joiningReports)
    .where(eq(joiningReports.joiningId, joiningId));
  return row ?? null;
}

export async function viewReport(s: ScopedSession, joining: JoiningRow): Promise<ReportView> {
  const row = await reportOf(s.tx, joining.id);
  if (!row)
    return {
      recorded: false,
      reportedDate: null,
      reportedTime: null,
      place: null,
      managerName: null,
      signed: false,
      signedAt: null,
      confirmed: false,
      confirmedByName: null,
      confirmedAt: null,
      recordedByName: null,
      recordedByViewer: false,
    };
  const names = await userNames(s.tx, [row.confirmedBy, row.createdBy]);
  const manager = row.managerPersonId
    ? (await personNames(s.tx, s.actor.orgId, [row.managerPersonId])).get(row.managerPersonId)
    : null;
  const [org] = await s.tx
    .select({ zone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return {
    recorded: true,
    reportedDate: row.reportedDate,
    reportedTime: clockIn(row.reportedAt, org?.zone ?? 'Asia/Kolkata'),
    place: row.place,
    managerName: manager?.name ?? null,
    signed: row.signState === 'signed',
    signedAt: row.signedAt?.toISOString() ?? null,
    confirmed: row.confirmedAt !== null,
    confirmedByName: row.confirmedBy ? (names.get(row.confirmedBy) ?? null) : null,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    recordedByName: row.createdBy ? (names.get(row.createdBy) ?? null) : null,
    recordedByViewer: row.createdBy !== null && row.createdBy === s.actor.userId,
  };
}

const clockIn = (at: Date, zone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);

const longDate = (date: string): string => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
};

/** The place to offer first: what HR set for this joiner, else the name of the seat's location. */
export async function defaultPlace(s: ScopedSession, joining: JoiningRow): Promise<string> {
  if (joining.reportPlace) return joining.reportPlace;
  const facts = joining.facts as { locationName?: string | null };
  if (facts.locationName) return facts.locationName;
  if (!joining.locationId) return '';
  const [place] = await s.tx
    .select({ name: locations.name })
    .from(locations)
    .where(eq(locations.id, joining.locationId));
  return place?.name ?? '';
}

/**
 * HR records that the joiner reported: when and where. This makes the report as a PDF and opens a
 * signing request with the joiner as the one signer. Recording again before it is signed replaces it.
 */
export async function recordJoiningReport(
  s: ScopedSession,
  joiningId: string,
  raw: ReportInput,
  deps: DocumentDeps = {},
): Promise<void> {
  const row = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const parsed = reportInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidReport');
  const input = parsed.data;
  if (row.status !== 'preparing') throw new ConflictError('errors.joining.notPreparing');
  const today = await sessionToday(s);
  if (input.reportedDate > today) throw new ValidationError('errors.joining.reportInFuture');
  if (!row.candidateUserId) throw new ConflictError('errors.joining.noCandidateLogin');
  const t = trustedSession(s);
  const w = delegated(s, SIGNING_GRANTS);
  const existing = await reportOf(s.tx, row.id);
  if (existing?.signState === 'signed') throw new ConflictError('errors.joining.reportSigned');
  const [org] = await s.tx
    .select({ zone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  const reportedAt = instantInZone(
    input.reportedDate,
    input.reportedTime,
    org?.zone ?? 'Asia/Kolkata',
  );
  const manager = await managerForSeat(t, row.positionId, input.reportedDate).catch(() => null);
  const facts = row.facts as {
    candidateName?: string;
    positionTitle?: string;
    departmentName?: string;
  };
  const company = await orgName(s.tx, s.actor.orgId);
  const bytes = simplePdf(`Joining report: ${facts.candidateName ?? ''}`, [
    `${company}`,
    `Name: ${facts.candidateName ?? ''}`,
    `Position: ${facts.positionTitle ?? ''}`,
    `Department: ${facts.departmentName ?? ''}`,
    `Reporting manager: ${manager?.name ?? 'To be confirmed'}`,
    `Reported on: ${longDate(input.reportedDate)} at ${input.reportedTime}`,
    `Place: ${input.place}`,
    'I confirm that I reported for duty on the date, at the time and at the place stated above.',
  ]);
  if (existing?.signingRequestId) {
    // The earlier request is closed, not deleted: its record stays.
    await cancelSigningRequest(
      w,
      { requestId: existing.signingRequestId, reason: 'Recorded again' },
      deps,
    ).catch(() => undefined);
  }
  const stored = await storeDocument(
    w,
    {
      typeKey: DOCUMENT_TYPES.report,
      ownerEntityType: PERSON_OWNER_TYPE,
      ownerEntityId: row.personId,
      subjectUserId: row.candidateUserId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
      title: 'Joining report',
      fileName: 'joining-report.pdf',
      mediaType: 'application/pdf',
      bytes,
      // The report is drawn by the system; the person signs it, they do not replace it.
      source: 'generated',
    },
    deps,
  );
  const now = (deps.now ?? (() => new Date()))();
  const request = await createSigningRequest(
    w,
    {
      documentId: stored.document.id,
      signers: [{ userId: row.candidateUserId, roleLabel: 'Employee' }],
      expiresAt: new Date(
        now.getTime() + (await loadSettings(s.tx, s.actor.orgId)).signingWindowDays * 86_400_000,
      ),
      title: 'Joining report',
    },
    deps,
  );
  const values = {
    reportedAt,
    reportedDate: input.reportedDate,
    place: input.place,
    managerPersonId: manager?.personId ?? null,
    documentId: stored.document.id,
    signingRequestId: request.id,
    signState: 'unsigned',
    signedAt: null,
    confirmedBy: null,
    confirmedAt: null,
    updatedBy: s.actor.userId,
  };
  if (existing)
    await s.tx.update(joiningReports).set(values).where(eq(joiningReports.id, existing.id));
  else
    await s.tx
      .insert(joiningReports)
      .values({ ...values, orgId: s.actor.orgId, joiningId: row.id, createdBy: s.actor.userId });
  await addEvent(s, {
    joiningId: row.id,
    kind: existing ? 'report_replaced' : 'report_recorded',
    detail: { date: input.reportedDate },
  });
  await auditJoining(s, row.id, 'joining.report.record', { date: input.reportedDate });
  await notifyQuietly(
    t,
    joiningEvents.reportToSign,
    [row.candidateUserId],
    { placeName: input.place },
    STAFF_LINKS.candidateWelcome,
  );
}

export const signReportInput = z.strictObject({
  signature: z.strictObject({
    method: z.enum(['typed', 'drawn']),
    typedName: z.string().trim().max(80).nullish(),
    drawnPng: z.string().max(400_000).nullish(),
    consentAccepted: z.literal(true),
  }),
});

/** The joiner signs their joining report. Core takes the signer from the session: only they can. */
export async function signJoiningReport(
  s: ScopedSession,
  raw: z.input<typeof signReportInput>,
  deps: DocumentDeps = {},
): Promise<{ signedAt: string }> {
  const parsed = signReportInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidRequest');
  const who = await joinerAccess(s);
  if (!who.joining) throw new NotFoundError();
  const [row] = await who.t.tx
    .select()
    .from(joiningReports)
    .where(eq(joiningReports.joiningId, who.joining.id))
    .for('update');
  if (!row || !row.signingRequestId) throw new NotFoundError();
  if (row.signState === 'signed') throw new ConflictError('errors.joining.alreadySigned');
  const { signature } = parsed.data;
  const signed = await signDocument(
    s,
    {
      requestId: row.signingRequestId,
      method: signature.method,
      ...(signature.typedName ? { typedName: signature.typedName } : {}),
      ...(signature.drawnPng
        ? { drawnPng: Uint8Array.from(Buffer.from(signature.drawnPng, 'base64')) }
        : {}),
      consentAccepted: true,
    },
    deps,
  );
  if (!signed.completed) throw new ConflictError('errors.joining.notReady');
  const now = new Date();
  await who.t.tx
    .update(joiningReports)
    .set({ signState: 'signed', signedAt: now, updatedBy: who.userId })
    .where(eq(joiningReports.id, row.id));
  await addEvent(s, { joiningId: who.joining.id, kind: 'report_signed' });
  await s.audit({
    action: 'joining.report.sign',
    entityType: 'joining.report',
    entityId: row.id,
    metadata: { joiningId: who.joining.id },
  });
  return { signedAt: now.toISOString() };
}

/** HR confirms the signed report. Not the person who recorded it: someone else checks. */
export async function confirmJoiningReport(s: ScopedSession, joiningId: string): Promise<void> {
  const row = await staffJoining(s, joiningId, p['joining.record.manage'], { lock: true });
  const report = await reportOf(s.tx, row.id);
  if (!report) throw new NotFoundError();
  if (report.signState !== 'signed') throw new ConflictError('errors.joining.reportNotSigned');
  if (report.confirmedAt) throw new ConflictError('errors.joining.alreadyConfirmed');
  if (report.createdBy === s.actor.userId) throw new AccessDeniedError('errors.core.makerChecker');
  await s.tx
    .update(joiningReports)
    .set({ confirmedBy: s.actor.userId, confirmedAt: new Date(), updatedBy: s.actor.userId })
    .where(eq(joiningReports.id, report.id));
  await addEvent(s, { joiningId: row.id, kind: 'report_confirmed' });
  await auditJoining(s, row.id, 'joining.report.confirm', {});
}

/** A short-lived link to the report: the signed copy once signed. HR in scope, or the joiner. */
export async function joiningReportLink(
  s: ScopedSession,
  input: { joiningId?: string | undefined },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  let joining: JoiningRow;
  if (
    s.actor.userType === 'staff' &&
    input.joiningId &&
    hasPermission(s.actor, p['joining.record.read'])
  ) {
    requireStaff(s);
    joining = await staffJoining(s, input.joiningId, p['joining.record.read']);
  } else {
    const who = await joinerAccess(s);
    if (!who.joining) throw new NotFoundError();
    joining = who.joining;
  }
  const report = await reportOf(s.tx, joining.id).catch(() => null);
  const row = report ?? (await reportOf(trustedSession(s).tx, joining.id));
  if (!row?.documentId) throw new NotFoundError();
  const w = delegated(s, SIGNING_GRANTS);
  if (row.signState === 'signed' && row.signingRequestId)
    return requestSigningDownload(w, row.signingRequestId, deps);
  const link = await requestDownload(w, row.documentId, {}, deps);
  return { url: link.url, fileName: link.fileName };
}
