import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  applications,
  approvalRequests,
  grades,
  jobOpenings,
  locations,
  offerEvents,
  offerExtensions,
  offers,
  offerVersions,
  salaryStructures,
  salaryStructureVersions,
  type OfferChange,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  getVisibleRequest,
  hasPermission,
  NotFoundError,
  revealPermission,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import {
  AUDIT,
  CURRENT_PAY_PURPOSE,
  OFFER_APPROVAL,
  OFFER_EXTENSION_APPROVAL,
  OFFER_WITHDRAWAL_APPROVAL,
  PAY_PURPOSE,
  offersPermissions as p,
} from './permissions';
import { offersResource, requirePermission, sessionToday, userNames } from './context';
import { changeBasisPoints, openBreakdown, type StoredBreakdown } from './compute';
import { REVISION_ROUND } from './seat';
import {
  canTransition,
  EDITABLE_STATES,
  type OfferState,
  type OfferVersionStatus,
  type RangeState,
  validUntilOf,
} from './state';
import { requireFiguresRead } from './figure-reads';
import { PAY_MASK } from './format';

/*
 * What the screens read. Every response shows pay masked: the amounts come back only from
 * `revealOffer` (permission in scope, a reason, an audit row written first) or from the maker's own
 * draft (`loadDraft`, which is logged the same way). Nothing here carries an amount in a name, a
 * title or a URL.
 */

export type OfferRow = typeof offers.$inferSelect;
export type VersionRow = typeof offerVersions.$inferSelect;

export interface VersionView {
  id: string;
  versionNo: number;
  status: OfferVersionStatus;
  joiningDate: string;
  validUntil: string;
  /** The approved date, when an extension has moved `validUntil` past it. */
  extendedFrom: string | null;
  /** HR reworded this version's letter. */
  reworded: boolean;
  location: { id: string; name: string } | null;
  workState: string | null;
  probationMonths: number | null;
  noticeDays: number | null;
  structure: { code: string; name: string; versionNo: number } | null;
  bandState: RangeState;
  budgetState: RangeState;
  bandException: boolean;
  budgetException: boolean;
  exceptionReason: string | null;
  wageOk: boolean;
  changes: OfferChange[];
  returnedComment: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  sentAt: string | null;
  letterState: string;
  hasLetter: boolean;
  createdByName: string | null;
  /** Always the mask. */
  annualPay: string;
  currentPay: string | null;
  approvalRequestId: string | null;
  approvalStatus: string | null;
}

export interface EventView {
  id: string;
  kind: string;
  versionNo: number | null;
  actorName: string | null;
  actorKind: string;
  note: string | null;
  detail: Record<string, unknown>;
  at: string;
}

export interface OfferView {
  id: string;
  applicationId: string;
  applicationNumber: string;
  candidate: { id: string; name: string; hasAccount: boolean };
  openingTitle: string;
  position: { id: string };
  grade: { code: string; label: string; rank: number };
  state: OfferState;
  currentVersionNo: number;
  sentAt: string | null;
  respondedAt: string | null;
  withdrawReason: string | null;
  didNotJoin: { on: string; reason: string | null; byName: string | null } | null;
  /** A revision that no longer holds its seat: what the candidate had was open until this date. */
  seatReleased: { openUntil: string } | null;
  /** The candidate tried to accept the copy that is out and could not: HR has something to put right. */
  acceptRefused: { at: string; reason: 'seat_filled' | 'seat_taken' } | null;
  /** The latest longer validity asked for, if any. */
  extension: { toDate: string; status: string; reason: string } | null;
  versions: VersionView[];
  events: EventView[];
  /** The approval of the current version (or of the withdrawal or extension while pending). */
  approval: {
    requestId: string;
    status: string;
    kind: 'offer' | 'withdrawal' | 'extension';
  } | null;
  /** A pending approval of a letter with typed figures this viewer has not ticked as read. */
  figuresToRead: boolean;
  /** The same, for a viewer who may not read them and so cannot approve it. */
  figuresNoAccess: boolean;
  can: {
    edit: boolean;
    submit: boolean;
    takeBack: boolean;
    send: boolean;
    share: boolean;
    withdraw: boolean;
    requestWithdrawal: boolean;
    issueAppointment: boolean;
    reveal: boolean;
    reword: boolean;
    extend: boolean;
    /** Read the letter and its wording before deciding on it. */
    readWording: boolean;
  };
}

export const payOf = (row: Pick<VersionRow, 'annualPayEnc'>) => row.annualPayEnc;

export async function openPay(
  orgId: string,
  envelope: string,
  purpose: string = PAY_PURPOSE,
): Promise<bigint> {
  return BigInt(await getFieldCipher().decrypt(envelope, { orgId, purpose }));
}

/** Loads an offer by id inside the actor's scope for `permission`; out of scope is "not found". */
export async function loadOfferRow(
  s: ScopedSession,
  offerId: string,
  permission: string,
  options: { lock?: boolean } = {},
): Promise<OfferRow> {
  const scope = await s.where(offersResource, permission);
  const query = s.tx
    .select()
    .from(offers)
    .where(and(scope, eq(offers.id, offerId)));
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

export async function loadOfferByApplication(
  s: ScopedSession,
  applicationId: string,
  permission: string,
  options: { lock?: boolean } = {},
): Promise<OfferRow | null> {
  const scope = await s.where(offersResource, permission);
  const query = s.tx
    .select()
    .from(offers)
    .where(and(scope, eq(offers.applicationId, applicationId)));
  const [row] = await (options.lock ? query.for('update') : query);
  return row ?? null;
}

export async function versionsOf(
  s: ScopedSession,
  offerId: string,
  options: { lock?: boolean } = {},
): Promise<VersionRow[]> {
  const query = s.tx
    .select()
    .from(offerVersions)
    .where(and(eq(offerVersions.orgId, s.actor.orgId), eq(offerVersions.offerId, offerId)))
    .orderBy(asc(offerVersions.versionNo));
  return options.lock ? query.for('update') : query;
}

export async function currentVersion(
  s: ScopedSession,
  offer: Pick<OfferRow, 'id' | 'currentVersionNo'>,
  options: { lock?: boolean } = {},
): Promise<VersionRow> {
  const query = s.tx
    .select()
    .from(offerVersions)
    .where(
      and(
        eq(offerVersions.orgId, s.actor.orgId),
        eq(offerVersions.offerId, offer.id),
        eq(offerVersions.versionNo, offer.currentVersionNo),
      ),
    );
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

export async function addEvent(
  s: ScopedSession,
  input: {
    offerId: string;
    versionId?: string | null;
    kind: string;
    note?: string | null;
    detail?: Record<string, unknown>;
    actorKind?: 'staff' | 'candidate' | 'system';
  },
): Promise<void> {
  await s.tx.insert(offerEvents).values({
    orgId: s.actor.orgId,
    offerId: input.offerId,
    versionId: input.versionId ?? null,
    kind: input.kind,
    actorId: s.actor.userId,
    actorKind:
      input.actorKind ??
      (s.actor.userType === 'candidate' ? 'candidate' : s.actor.userId ? 'staff' : 'system'),
    note: input.note ?? null,
    detail: input.detail ?? {},
  });
}

async function structureLabels(s: ScopedSession, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { code: string; name: string; versionNo: number }>();
  const rows = await s.tx
    .select({
      id: salaryStructureVersions.id,
      versionNo: salaryStructureVersions.versionNo,
      code: salaryStructures.code,
      name: salaryStructures.name,
    })
    .from(salaryStructureVersions)
    .innerJoin(salaryStructures, eq(salaryStructures.id, salaryStructureVersions.structureId))
    .where(inArray(salaryStructureVersions.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, { code: r.code, name: r.name, versionNo: r.versionNo }]));
}

/** The approval requests of the offer, its versions and its extensions, newest per record. */
async function approvalsFor(s: ScopedSession, offerId: string, recordIds: readonly string[]) {
  const ids = [offerId, ...recordIds];
  const rows = await s.tx
    .select({
      id: approvalRequests.id,
      entityType: approvalRequests.entityType,
      entityId: approvalRequests.entityId,
      status: approvalRequests.status,
      createdAt: approvalRequests.createdAt,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        inArray(approvalRequests.entityType, [
          OFFER_APPROVAL,
          OFFER_WITHDRAWAL_APPROVAL,
          OFFER_EXTENSION_APPROVAL,
        ]),
        inArray(approvalRequests.entityId, ids),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const byEntity = new Map<string, (typeof rows)[number]>();
  for (const row of rows) byEntity.set(`${row.entityType}:${row.entityId}`, row);
  return byEntity;
}

/**
 * What of an event's detail a screen may see, kind by kind. Everything else stays on the record:
 * the sealed list of figures, the seal and file keys of a printing, approval step ids.
 */
const SHOWN_DETAIL: Record<string, readonly string[]> = {
  version_created: ['versionNo', 'from'],
  submitted: ['versionNo', 'bandException', 'budgetException'],
  approved: ['versionNo'],
  sent: ['versionNo', 'signingReference'],
  message_refused: ['channel', 'reason'],
  accepted: ['method'],
  reminder_sent: ['leadDays'],
  withdrawn: ['approved'],
  withdrawal_declined: ['outcome'],
  extension_requested: ['from', 'to'],
  extension_approved: ['from', 'to'],
  extended: ['from', 'to'],
  extension_failed: ['to'],
  did_not_join: ['on', 'appointmentsCancelled'],
  did_not_join_undone: ['reopened', 'markedBy'],
  figures_read: ['count', 'differing'],
};

const shownDetail = (kind: string, detail: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    (SHOWN_DETAIL[kind] ?? []).filter((key) => key in detail).map((key) => [key, detail[key]]),
  );

/**
 * Whether the viewer may open an approval request. Not everyone who may read an offer may read its
 * approval (its maker, its approvers and approval readers may), and a screen that is handed the
 * reference asks for it.
 */
async function mayOpenRequest(s: ScopedSession, requestId: string): Promise<boolean> {
  try {
    await getVisibleRequest(s, requestId);
    return true;
  } catch (error) {
    if (error instanceof NotFoundError) return false;
    throw error;
  }
}

export async function canActOn(
  s: ScopedSession,
  permission: string,
  offer: OfferRow,
): Promise<boolean> {
  if (!hasPermission(s.actor, permission)) return false;
  return s.allows(offersResource, permission, offer as unknown as Record<string, unknown>);
}

/** The offer as the staff screens see it: masked, with versions, history and what the viewer may do. */
export async function buildOfferView(s: ScopedSession, offer: OfferRow): Promise<OfferView> {
  const orgId = s.actor.orgId;
  const versions = await versionsOf(s, offer.id);
  const [app] = await s.tx
    .select({
      number: applications.number,
      name: applications.fullName,
      title: jobOpenings.publicTitle,
      userId: applications.candidateUserId,
    })
    .from(applications)
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .where(eq(applications.id, offer.applicationId));
  const [grade] = await s.tx
    .select({ code: grades.code, label: grades.label, rank: grades.rank })
    .from(grades)
    .where(eq(grades.id, offer.gradeId));
  const events = await s.tx
    .select()
    .from(offerEvents)
    .where(and(eq(offerEvents.orgId, orgId), eq(offerEvents.offerId, offer.id)))
    .orderBy(desc(offerEvents.createdAt));
  const labels = await structureLabels(
    s,
    versions.map((v) => v.structureVersionId),
  );
  const places = await s.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(
      inArray(
        locations.id,
        versions.map((v) => v.locationId).filter((id): id is string => Boolean(id)),
      ),
    );
  const placeName = new Map(places.map((l) => [l.id, l.name]));
  const names = await userNames(s.tx, orgId, [
    ...versions.map((v) => v.createdBy),
    ...events.map((e) => e.actorId),
    offer.didNotJoinBy,
  ]);
  // Only the current version's: one that failed on an earlier letter says nothing about this one.
  const currentId = versions.find((v) => v.versionNo === offer.currentVersionNo)?.id;
  const [extension] = currentId
    ? await s.tx
        .select()
        .from(offerExtensions)
        .where(and(eq(offerExtensions.orgId, orgId), eq(offerExtensions.versionId, currentId)))
        .orderBy(desc(offerExtensions.createdAt))
        .limit(1)
    : [];
  const approvals = await approvalsFor(s, offer.id, [
    ...versions.map((v) => v.id),
    ...(extension ? [extension.id] : []),
  ]);
  const versionNo = new Map(versions.map((v) => [v.id, v.versionNo]));
  // Which of the versions' own requests the viewer may be given the reference of.
  const openable = new Set<string>();
  for (const v of versions) {
    const request = approvals.get(`${OFFER_APPROVAL}:${v.id}`);
    if (request && (await mayOpenRequest(s, request.id))) openable.add(request.id);
  }

  const versionViews: VersionView[] = versions.map((v) => {
    const approval = approvals.get(`${OFFER_APPROVAL}:${v.id}`);
    return {
      id: v.id,
      versionNo: v.versionNo,
      status: v.status as OfferVersionStatus,
      joiningDate: v.joiningDate,
      validUntil: validUntilOf(v),
      extendedFrom: v.extendedUntil ? v.validUntil : null,
      reworded: v.wordingEnc !== null,
      location: v.locationId ? { id: v.locationId, name: placeName.get(v.locationId) ?? '' } : null,
      workState: v.workState,
      probationMonths: v.probationMonths,
      noticeDays: v.noticeDays,
      structure: labels.get(v.structureVersionId) ?? null,
      bandState: v.bandState as RangeState,
      budgetState: v.budgetState as RangeState,
      bandException: v.bandException,
      budgetException: v.budgetException,
      exceptionReason: v.exceptionReason,
      wageOk: v.wageOk,
      changes: v.changeSummary,
      returnedComment: v.returnedComment,
      submittedAt: v.submittedAt?.toISOString() ?? null,
      approvedAt: v.approvedAt?.toISOString() ?? null,
      sentAt: v.sentAt?.toISOString() ?? null,
      letterState: v.letterState,
      hasLetter: v.letterDocumentId !== null,
      createdByName: v.createdBy ? (names.get(v.createdBy) ?? null) : null,
      annualPay: PAY_MASK,
      currentPay: v.currentPayEnc ? PAY_MASK : null,
      approvalRequestId: approval && openable.has(approval.id) ? approval.id : null,
      approvalStatus: approval && openable.has(approval.id) ? approval.status : null,
    };
  });

  const state = offer.state as OfferState;
  const current = versions.find((v) => v.versionNo === offer.currentVersionNo);
  const withdrawal = approvals.get(`${OFFER_WITHDRAWAL_APPROVAL}:${offer.id}`);
  const currentApproval = current ? approvals.get(`${OFFER_APPROVAL}:${current.id}`) : undefined;
  const manage = await canActOn(s, p['offers.offer.manage'], offer);
  const extending =
    extension?.status === 'pending'
      ? approvals.get(`${OFFER_EXTENSION_APPROVAL}:${extension.id}`)
      : undefined;
  const reveal = await canActOn(s, revealPermission('salary'), offer);
  const latest =
    state === 'withdrawal_pending' && withdrawal
      ? { requestId: withdrawal.id, status: withdrawal.status, kind: 'withdrawal' as const }
      : extending
        ? { requestId: extending.id, status: extending.status, kind: 'extension' as const }
        : currentApproval
          ? {
              requestId: currentApproval.id,
              status: currentApproval.status,
              kind: 'offer' as const,
            }
          : null;
  const approval = latest && (await mayOpenRequest(s, latest.requestId)) ? latest : null;

  // The newest of what gives or takes a revision's hold on its seat (the events are newest first).
  const hold = events.find((e) =>
    ['sent', 'revision_requested', 'expired', 'hold_lapsed'].includes(e.kind),
  );
  const had =
    hold?.kind === 'hold_lapsed' && REVISION_ROUND.includes(state)
      ? versions.find((x) => x.id === hold.versionId)
      : undefined;
  const attempt =
    state === 'sent' ? events.find((e) => ['sent', 'accept_refused'].includes(e.kind)) : undefined;

  return {
    id: offer.id,
    applicationId: offer.applicationId,
    applicationNumber: app?.number ?? '',
    candidate: {
      id: offer.candidateId,
      name: app?.name ?? '',
      hasAccount: Boolean(offer.candidateUserId),
    },
    openingTitle: app?.title ?? '',
    position: { id: offer.positionId },
    grade: grade ?? { code: '', label: '', rank: 0 },
    state,
    currentVersionNo: offer.currentVersionNo,
    sentAt: offer.sentAt?.toISOString() ?? null,
    respondedAt: offer.respondedAt?.toISOString() ?? null,
    withdrawReason: offer.withdrawReason,
    didNotJoin: offer.didNotJoinOn
      ? {
          on: offer.didNotJoinOn,
          reason: offer.didNotJoinReason,
          byName: offer.didNotJoinBy ? (names.get(offer.didNotJoinBy) ?? null) : null,
        }
      : null,
    seatReleased: had ? { openUntil: validUntilOf(had) } : null,
    acceptRefused:
      attempt?.kind === 'accept_refused'
        ? {
            at: attempt.createdAt.toISOString(),
            reason: attempt.detail['reason'] === 'seat_taken' ? 'seat_taken' : 'seat_filled',
          }
        : null,
    extension: extension
      ? { toDate: extension.toDate, status: extension.status, reason: extension.reason }
      : null,
    versions: versionViews.reverse(),
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      versionNo: e.versionId ? (versionNo.get(e.versionId) ?? null) : null,
      actorName: e.actorId ? (names.get(e.actorId) ?? null) : null,
      actorKind: e.actorKind,
      note: e.note,
      detail: shownDetail(e.kind, e.detail),
      at: e.createdAt.toISOString(),
    })),
    approval,
    ...(await figureGate(s, approval, current, extension)),
    can: {
      edit: manage && EDITABLE_STATES.includes(state),
      submit: manage && state === 'draft' && current?.status === 'draft',
      takeBack: manage && state === 'pending_approval',
      send: manage && state === 'approved' && current?.letterState === 'ready',
      share: manage && state === 'sent',
      withdraw: manage && canTransition(state, 'withdraw'),
      requestWithdrawal: manage && canTransition(state, 'request_withdrawal'),
      issueAppointment:
        state === 'accepted' && (await canActOn(s, p['offers.appointment.issue'], offer)),
      reveal,
      reword: manage && state === 'draft' && current?.status === 'draft',
      extend:
        manage &&
        state === 'sent' &&
        current !== undefined &&
        validUntilOf(current) >= (await sessionToday(s)) &&
        !['pending', 'approved', 'rendering'].includes(extension?.status ?? ''),
      readWording: manage || reveal,
    },
  };
}

/** Only a yes or no: what the figures are is read through `getOfferWording`, which is logged. */
async function figureGate(
  s: ScopedSession,
  approval: OfferView['approval'],
  current: VersionRow | undefined,
  extension: { id: string; toDate: string } | undefined,
): Promise<{ figuresToRead: boolean; figuresNoAccess: boolean }> {
  const clear = { figuresToRead: false, figuresNoAccess: false };
  if (approval?.status !== 'pending' || approval.kind === 'withdrawal' || !current) return clear;
  if (!current.wordingEnc) return clear;
  const waiting = approval.kind === 'extension' ? (extension ?? null) : null;
  try {
    await requireFiguresRead(s, current, s, waiting);
    return clear;
  } catch (error) {
    if (error instanceof ConflictError && error.code === 'errors.offers.figuresUnread')
      return { ...clear, figuresToRead: true };
    if (error instanceof AccessDeniedError && error.code === 'errors.offers.figuresNoAccess')
      return { ...clear, figuresNoAccess: true };
    throw error;
  }
}

export async function getOfferById(s: ScopedSession, offerId: string): Promise<OfferView> {
  requirePermission(s, p['offers.offer.read']);
  return buildOfferView(s, await loadOfferRow(s, offerId, p['offers.offer.read']));
}

export async function getOfferForApplication(
  s: ScopedSession,
  applicationId: string,
): Promise<OfferView | null> {
  requirePermission(s, p['offers.offer.read']);
  const row = await loadOfferByApplication(s, applicationId, p['offers.offer.read']);
  return row ? buildOfferView(s, row) : null;
}

// ------------------------------------------------------------------------------------- reveal

export interface RevealedOffer {
  versionNo: number;
  annualPayPaise: string;
  monthlyPaise: string;
  currentPayPaise: string | null;
  /** Percent change from the stated current pay, in basis points; null without a current pay. */
  changeBasisPoints: number | null;
  breakdown: StoredBreakdown;
}

const cleanReason = (reason: string | undefined): string => {
  const text = (reason ?? '').trim();
  if (text.length < 5 || text.length > 200)
    throw new ValidationError('errors.offers.reasonRequired');
  return text;
};

/**
 * The amounts of one version in clear, for a user holding `sensitive.salary.reveal` in scope. A
 * reason is required and the audit row is written first, in the same transaction.
 */
export async function revealOffer(
  s: ScopedSession,
  offerId: string,
  input: { versionNo?: number | undefined; reason: string },
): Promise<RevealedOffer> {
  const reason = cleanReason(input.reason);
  requirePermission(s, p['offers.offer.read']);
  const offer = await loadOfferRow(s, offerId, p['offers.offer.read']);
  if (!(await canActOn(s, revealPermission('salary'), offer))) throw new AccessDeniedError();
  const versions = await versionsOf(s, offer.id);
  const version = versions.find((v) => v.versionNo === (input.versionNo ?? offer.currentVersionNo));
  if (!version) throw new NotFoundError();
  await s.audit({
    action: 'reveal',
    entityType: AUDIT.offer,
    entityId: offer.id,
    metadata: { field: 'annualPay', kind: 'salary', versionNo: version.versionNo, reason },
  });
  return revealedFrom(s.actor.orgId, version);
}

export async function revealedFrom(orgId: string, version: VersionRow): Promise<RevealedOffer> {
  const annual = await openPay(orgId, version.annualPayEnc);
  const current = version.currentPayEnc
    ? await openPay(orgId, version.currentPayEnc, CURRENT_PAY_PURPOSE)
    : null;
  return {
    versionNo: version.versionNo,
    annualPayPaise: annual.toString(),
    monthlyPaise: (annual / 12n).toString(),
    currentPayPaise: current?.toString() ?? null,
    changeBasisPoints: changeBasisPoints(current, annual),
    breakdown: await openBreakdown(orgId, version.breakdownEnc),
  };
}

// ------------------------------------------------------------------------------------- list

export interface OfferListRow {
  id: string;
  applicationId: string;
  candidateName: string;
  openingTitle: string;
  gradeCode: string;
  state: OfferState;
  versionNo: number;
  validUntil: string;
  joiningDate: string;
  bandState: RangeState;
  budgetState: RangeState;
  exception: boolean;
  annualPay: string;
  updatedAt: string;
}

export async function listOffers(
  s: ScopedSession,
  filter: { states?: readonly OfferState[] | undefined; search?: string | undefined } = {},
): Promise<OfferListRow[]> {
  requirePermission(s, p['offers.offer.read']);
  const scope = await s.where(offersResource, p['offers.offer.read']);
  const search = filter.search?.trim();
  const rows = await s.tx
    .select({
      offer: offers,
      version: offerVersions,
      name: applications.fullName,
      title: jobOpenings.publicTitle,
      gradeCode: grades.code,
    })
    .from(offers)
    .innerJoin(
      offerVersions,
      and(
        eq(offerVersions.offerId, offers.id),
        eq(offerVersions.versionNo, offers.currentVersionNo),
      ),
    )
    .innerJoin(applications, eq(applications.id, offers.applicationId))
    .innerJoin(jobOpenings, eq(jobOpenings.id, offers.openingId))
    .innerJoin(grades, eq(grades.id, offers.gradeId))
    .where(
      and(
        scope,
        filter.states && filter.states.length > 0
          ? inArray(offers.state, [...filter.states])
          : undefined,
        search
          ? sql`${applications.fullName} ilike ${`%${search.replace(/[%_\\]/g, '\\$&')}%`}`
          : undefined,
      ),
    )
    .orderBy(desc(offers.updatedAt))
    .limit(200);
  return rows.map((r) => ({
    id: r.offer.id,
    applicationId: r.offer.applicationId,
    candidateName: r.name,
    openingTitle: r.title,
    gradeCode: r.gradeCode,
    state: r.offer.state as OfferState,
    versionNo: r.version.versionNo,
    validUntil: validUntilOf(r.version),
    joiningDate: r.version.joiningDate,
    bandState: r.version.bandState as RangeState,
    budgetState: r.version.budgetState as RangeState,
    exception: r.version.bandException || r.version.budgetException,
    annualPay: PAY_MASK,
    updatedAt: r.offer.updatedAt.toISOString(),
  }));
}

/** The offer states of applications, for the board and the candidate record (no amounts, scope applied). */
export async function offerStatesFor(
  s: ScopedSession,
  applicationIds: readonly string[],
): Promise<Record<string, { offerId: string; state: OfferState }>> {
  if (applicationIds.length === 0 || !hasPermission(s.actor, p['offers.offer.read'])) return {};
  const scope = await s.where(offersResource, p['offers.offer.read']);
  const rows = await s.tx
    .select({ id: offers.id, applicationId: offers.applicationId, state: offers.state })
    .from(offers)
    .where(and(scope, inArray(offers.applicationId, [...applicationIds])));
  return Object.fromEntries(
    rows.map((r) => [r.applicationId, { offerId: r.id, state: r.state as OfferState }]),
  );
}
