import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  applications,
  locations,
  people,
  offers,
  onboardingCases,
  onboardingEvents,
  onboardingItems,
  type Executor,
} from '@solarhr/db';
import {
  ConflictError,
  getFieldCipher,
  NotFoundError,
  ScopedSession,
  ValidationError,
} from '@solarhr/core';
import { createPerson, normalizeIndianMobile } from '@solarhr/module-org';
import { markPreJoining, updateDetails } from '@solarhr/module-people';
import { offerStatutoryCover, offerTermsFor, type OfferTerms } from '@solarhr/module-offers';
import {
  applicability,
  joinsMidYear,
  parseConditions,
  postingKindOf,
  type Facts,
} from './applicability';
import {
  addEvent,
  applicationsResource,
  auditCase,
  type CaseRow,
  onboardingCasesResource,
  orgToday,
  requirePermission,
  requireStaff,
  sessionToday,
  staffAccess,
  trustedSession,
} from './context';
import { cancelKitSigning } from './kit/cancel';
import {
  notifyQuietly,
  onboardingEvents as events,
  caseLinkForCandidate,
  caseLinkForStaff,
} from './notify';
import { onboardingPermissions as p } from './permissions';
import { checklistAsOf, loadSettings } from './settings';
import { sectionApplies, SECTIONS, type SectionFacts } from './steps';
import {
  caseDueDate,
  caseStateFrom,
  daysToJoining,
  hasWorkFor,
  isOverdue,
  waitingOn,
  type CaseState,
  type ItemState,
  type WaitingOn,
} from './state';
import { orgsName, staffWithPermission } from './people-lookup';

/*
 * The case (ONB-01): opened when an offer is accepted (the hook below) or by HR for an accepted offer
 * that has none; carries the terms of the offer and the facts the checklist reads; creates the person
 * record that becomes the employee's record at joining (no employment yet); and keeps its status in
 * step with its items. Whenever a case becomes verified the registered hooks run in the same
 * transaction, so joining can take over without anyone retyping anything.
 */

export interface CaseFacts extends Facts {
  candidateName: string;
  positionTitle: string;
  departmentName: string;
  gradeLabel: string;
  locationName: string | null;
}

export interface OnboardingVerified {
  caseId: string;
  applicationId: string;
  personId: string;
  candidateId: string;
  verifiedAt: string;
}
export type OnboardingVerifiedHook = (s: ScopedSession, event: OnboardingVerified) => Promise<void>;

const verifiedHooks: OnboardingVerifiedHook[] = [];

/** Registers a function to run, in the transaction that verifies a case, once every item is accepted. */
export function registerOnboardingVerifiedHook(hook: OnboardingVerifiedHook): void {
  if (!verifiedHooks.includes(hook)) verifiedHooks.push(hook);
}

export const sectionFacts = (row: CaseRow): SectionFacts => ({
  esiApplies: row.facts.esiApplies === true,
  firstJob: row.firstJob,
});

/** The facts the checklist conditions read, with the answer the candidate gave about their first job. */
export const caseFacts = (row: CaseRow): Facts => ({
  ...(row.facts as Facts),
  firstJob: row.firstJob,
});

// ------------------------------------------------------------------------------------- opening

export interface OpenCaseResult {
  caseId: string;
  created: boolean;
}

/**
 * Opens the case of an accepted offer. Safe to call twice: an application has one case. Runs on a
 * session that may read the offer's terms (the hook passes the system session; staff pass their own
 * after the permission and scope check in `startCase`).
 */
export async function openCase(
  s: ScopedSession,
  applicationId: string,
  openedBy: 'offer_accepted' | 'hr' = 'offer_accepted',
): Promise<OpenCaseResult> {
  const orgId = s.actor.orgId;
  const trusted = trustedSession(s);
  const [existing] = await s.tx
    .select({ id: onboardingCases.id })
    .from(onboardingCases)
    .where(and(eq(onboardingCases.orgId, orgId), eq(onboardingCases.applicationId, applicationId)));
  if (existing) return { caseId: existing.id, created: false };

  const terms: OfferTerms = await offerTermsFor(trusted, applicationId);
  const [offer] = await s.tx
    .select()
    .from(offers)
    .where(and(eq(offers.orgId, orgId), eq(offers.id, terms.offerId)));
  if (!offer) throw new NotFoundError();
  const [app] = await s.tx
    .select({ name: applications.fullName, phone: applications.phone, email: applications.email })
    .from(applications)
    .where(eq(applications.id, applicationId));
  const settings = await loadSettings(s.tx, orgId);
  const today = await orgToday(s.tx, orgId);
  const [place] = terms.location
    ? await s.tx
        .select({ kind: locations.kind, stateCode: locations.stateCode, name: locations.name })
        .from(locations)
        .where(eq(locations.id, terms.location.id))
    : [];

  // The person record: no employment yet. Position, person and employment stay separate records.
  const phone = normalizeIndianMobile(app?.phone ?? null);
  // A person made by an earlier attempt for this application (a case removed by hand) is reused, never doubled.
  const [earlier] = await s.tx
    .select()
    .from(people)
    .where(and(eq(people.orgId, orgId), eq(people.importRef, `onboarding:${applicationId}`)));
  const person =
    earlier ??
    (await createPerson(trusted, {
      fullName: terms.candidateName || app?.name || 'New joiner',
      phone,
      importRef: `onboarding:${applicationId}`,
    }));
  await markPreJoining(trusted, person.id);
  if (app?.email) {
    // A malformed address is not worth stopping the case for: the candidate gives it again.
    try {
      await s.tx.transaction((inner) =>
        updateDetails(new ScopedSession(inner, trusted.actor, getFieldCipher()), person.id, {
          personalEmail: app.email,
        }),
      );
    } catch {
      // ignored: see above
    }
  }

  const facts: CaseFacts = {
    gradeRank: terms.grade.rank,
    gradeCode: terms.grade.code,
    legalEntityId: terms.legalEntityId,
    stateCode: place?.stateCode ?? terms.location?.stateCode ?? null,
    locationKind: place?.kind ?? null,
    postingKind: postingKindOf(place?.kind ?? null),
    joinsMidYear: joinsMidYear(terms.joiningDate, settings.fyStartMonth),
    esiApplies: (await offerStatutoryCover(trusted, applicationId)).esi,
    candidateName: terms.candidateName,
    positionTitle: terms.seat.title,
    departmentName: terms.department.name,
    gradeLabel: terms.grade.label,
    locationName: place?.name ?? terms.location?.name ?? null,
  };
  const [row] = await s.tx
    .insert(onboardingCases)
    .values({
      orgId,
      applicationId,
      offerId: terms.offerId,
      candidateId: offer.candidateId,
      candidateUserId: offer.candidateUserId,
      personId: person.id,
      positionId: offer.positionId,
      gradeId: offer.gradeId,
      departmentId: offer.departmentId,
      legalEntityId: offer.legalEntityId,
      locationId: terms.location?.id ?? null,
      stateCode: facts.stateCode as string | null,
      joiningDate: terms.joiningDate,
      dueDate: caseDueDate(terms.joiningDate, settings.dueDaysBeforeJoining),
      facts: facts as unknown as Record<string, unknown>,
      openedBy,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await syncItems(s, row!, today);
  await addEvent(s, {
    caseId: row!.id,
    kind: 'opened',
    detail: { via: openedBy },
    actorKind: openedBy === 'hr' ? 'hr' : 'system',
  });
  await auditCase(s, row!.id, 'onboarding.case.open', {
    applicationId,
    via: openedBy,
    joiningDate: terms.joiningDate,
  });
  await notifyQuietly(
    trusted,
    events.opened,
    [offer.candidateUserId],
    { companyName: await orgsName(s.tx, orgId) },
    caseLinkForCandidate(),
  );
  return { caseId: row!.id, created: true };
}

/**
 * Items the case should have today: the sections that apply, and the checklist documents in force
 * whose conditions hold. Missing ones are added; nothing started is ever removed.
 */
export async function syncItems(s: ScopedSession, row: CaseRow, today: string): Promise<number> {
  const orgId = s.actor.orgId;
  const facts = caseFacts(row);
  const sFacts = sectionFacts(row);
  const have = await s.tx
    .select({ key: onboardingItems.key })
    .from(onboardingItems)
    .where(eq(onboardingItems.caseId, row.id));
  const keys = new Set(have.map((r) => r.key));
  const toAdd: (typeof onboardingItems.$inferInsert)[] = [];
  let order = 0;
  for (const def of SECTIONS) {
    order += 10;
    if (keys.has(def.key)) continue;
    if (sectionApplies(def, sFacts) !== 'applies') continue;
    toAdd.push({
      orgId,
      caseId: row.id,
      kind: 'section',
      key: def.key,
      step: def.step,
      label: '',
      needsReview: def.needsReview,
      mandatory: true,
      sortOrder: order,
    });
  }
  const checklist = await checklistAsOf(s.tx, orgId, today);
  for (const item of checklist) {
    const key = `doc:${item.key}`;
    if (keys.has(key)) continue;
    if (applicability(parseConditions(item.conditions), facts) !== 'applies') continue;
    toAdd.push({
      orgId,
      caseId: row.id,
      kind: 'document',
      key,
      step: 'documents',
      label: item.label,
      hint: item.hint,
      checklistItemId: item.id,
      relatesTo: item.relatesTo,
      documentTypeKey: item.documentTypeKey,
      fileKinds: item.fileKinds,
      mandatory: item.mandatory,
      originalRequired: item.originalRequired,
      toFollowAllowed: item.toFollowAllowed,
      sortOrder: 1000 + item.sortOrder,
    });
  }
  if (toAdd.length > 0) {
    await s.tx.insert(onboardingItems).values(toAdd).onConflictDoNothing();
  }
  return toAdd.length;
}

// ------------------------------------------------------------------------------------- status

export type ItemRow = typeof onboardingItems.$inferSelect;

export async function loadItems(ex: Executor, caseId: string): Promise<ItemRow[]> {
  return ex
    .select()
    .from(onboardingItems)
    .where(eq(onboardingItems.caseId, caseId))
    .orderBy(asc(onboardingItems.sortOrder), asc(onboardingItems.key));
}

/**
 * Brings the case status in line with its items (open, in review, verified) and does what a change
 * of status means: stamps, audit, a note to HR when everything is in, and the verified hooks. A
 * cancelled case stays cancelled.
 */
export async function recomputeCase(s: ScopedSession, caseId: string): Promise<CaseState> {
  const [row] = await s.tx
    .select()
    .from(onboardingCases)
    .where(and(eq(onboardingCases.orgId, s.actor.orgId), eq(onboardingCases.id, caseId)))
    .for('update');
  if (!row) throw new NotFoundError();
  const items = await loadItems(s.tx, caseId);
  const from = row.status as CaseState;
  const to = caseStateFrom(
    from,
    items.map((i) => ({ status: i.status as ItemState, mandatory: i.mandatory })),
  );
  if (to === from) return to;
  const now = new Date();
  await s.tx
    .update(onboardingCases)
    .set({
      status: to,
      updatedBy: s.actor.userId,
      ...(to === 'in_review' ? { submittedAt: now } : {}),
      ...(to === 'verified' ? { verifiedAt: now, verifiedBy: s.actor.userId } : {}),
      ...(from === 'verified' ? { verifiedAt: null, verifiedBy: null } : {}),
      ...(to === 'open' ? { reopenReason: row.reopenReason } : {}),
    })
    .where(eq(onboardingCases.id, caseId));
  await addEvent(s, { caseId, kind: `status_${to}`, detail: { from } });
  await auditCase(
    s,
    caseId,
    'onboarding.case.status',
    { from, to },
    { status: from },
    { status: to },
  );
  const trusted = trustedSession(s);
  const name = String((row.facts as unknown as CaseFacts).candidateName ?? '');
  if (to === 'in_review') {
    await notifyQuietly(
      trusted,
      events.submitted,
      await staffWithPermission(s, p['onboarding.item.verify']),
      { candidateName: name },
      caseLinkForStaff(caseId),
    );
  }
  if (to === 'verified') {
    await notifyQuietly(
      trusted,
      events.verified,
      await staffWithPermission(s, p['onboarding.case.manage']),
      { candidateName: name },
      caseLinkForStaff(caseId),
    );
    const event: OnboardingVerified = {
      caseId,
      applicationId: row.applicationId,
      personId: row.personId,
      candidateId: row.candidateId,
      verifiedAt: now.toISOString(),
    };
    for (const hook of verifiedHooks) await hook(trusted, event);
  }
  return to;
}

// ------------------------------------------------------------------------------------- reading

export interface CaseSummary {
  caseId: string;
  applicationId: string;
  personId: string;
  status: CaseState;
  waitingOn: WaitingOn;
  candidateName: string;
  positionTitle: string;
  departmentName: string;
  locationName: string | null;
  joiningDate: string;
  dueDate: string;
  daysToJoining: number;
  overdue: boolean;
  counts: Record<ItemState, number>;
  /** Items that HR typed in for the candidate and still wait for someone else to check. */
  assistedOpen: number;
  /** Promised documents past their due date. */
  followOverdue: number;
  openedBy: string;
  esiApplies: boolean;
}

const emptyCounts = (): Record<ItemState, number> => ({
  not_started: 0,
  in_progress: 0,
  submitted: 0,
  accepted: 0,
  rejected: 0,
  to_follow: 0,
});

function summarise(row: CaseRow, items: ItemRow[], today: string): CaseSummary {
  const counts = emptyCounts();
  for (const item of items) counts[item.status as ItemState] += 1;
  const state = row.status as CaseState;
  const facts = row.facts as unknown as CaseFacts;
  return {
    caseId: row.id,
    applicationId: row.applicationId,
    personId: row.personId,
    status: state,
    waitingOn: waitingOn(
      state,
      items.map((i) => ({ status: i.status as ItemState, mandatory: i.mandatory })),
    ),
    candidateName: facts.candidateName ?? '',
    positionTitle: facts.positionTitle ?? '',
    departmentName: facts.departmentName ?? '',
    locationName: facts.locationName ?? null,
    joiningDate: row.joiningDate,
    dueDate: row.dueDate,
    daysToJoining: daysToJoining(today, row.joiningDate),
    overdue: state !== 'verified' && state !== 'cancelled' && isOverdue(row.dueDate, today),
    counts,
    assistedOpen: items.filter((i) => i.enteredVia === 'hr' && i.status === 'submitted').length,
    followOverdue: items.filter((i) => i.status === 'to_follow' && isOverdue(i.toFollowDue, today))
      .length,
    openedBy: row.openedBy,
    esiApplies: facts.esiApplies === true,
  };
}

export interface CaseFilter {
  status?: CaseState[] | undefined;
  /**
   * 'hr': cases with something HR can act on now (items to check, or the case waiting on HR).
   * 'candidate': cases where the candidate still has something to do. A case can be in both.
   * 'nobody': verified or cancelled cases.
   */
  waitingOn?: WaitingOn | undefined;
  search?: string | undefined;
  overdueOnly?: boolean | undefined;
}

/** The desk's queue: cases in scope, soonest joining first. */
export async function listCases(
  s: ScopedSession,
  filter: CaseFilter = {},
): Promise<{ today: string; cases: CaseSummary[] }> {
  requireStaff(s);
  requirePermission(s, p['onboarding.case.read']);
  const scope = await s.where(onboardingCasesResource, p['onboarding.case.read']);
  const today = await sessionToday(s);
  const rows = await s.tx
    .select()
    .from(onboardingCases)
    .where(
      and(
        scope,
        ...(filter.status && filter.status.length > 0
          ? [inArray(onboardingCases.status, filter.status)]
          : []),
      ),
    )
    .orderBy(asc(onboardingCases.joiningDate), desc(onboardingCases.createdAt))
    .limit(500);
  if (rows.length === 0) return { today, cases: [] };
  const items = await s.tx
    .select()
    .from(onboardingItems)
    .where(
      inArray(
        onboardingItems.caseId,
        rows.map((r) => r.id),
      ),
    );
  const byCase = new Map<string, ItemRow[]>();
  for (const item of items) {
    const list = byCase.get(item.caseId) ?? [];
    list.push(item);
    byCase.set(item.caseId, list);
  }
  const likeOf = (rowId: string) =>
    (byCase.get(rowId) ?? []).map((i) => ({
      status: i.status as ItemState,
      mandatory: i.mandatory,
    }));
  let cases = rows.map((r) => summarise(r, byCase.get(r.id) ?? [], today));
  const who = filter.waitingOn;
  if (who === 'hr' || who === 'candidate') {
    cases = cases.filter((c) => hasWorkFor(who, c.status, likeOf(c.caseId)));
  } else if (who) {
    cases = cases.filter((c) => c.waitingOn === who);
  }
  if (filter.overdueOnly) cases = cases.filter((c) => c.overdue || c.followOverdue > 0);
  const q = filter.search?.trim().toLowerCase();
  if (q) {
    cases = cases.filter((c) =>
      `${c.candidateName} ${c.positionTitle} ${c.departmentName}`.toLowerCase().includes(q),
    );
  }
  return { today, cases };
}

export async function caseSummaryOf(s: ScopedSession, row: CaseRow): Promise<CaseSummary> {
  const today = await sessionToday(s);
  return summarise(row, await loadItems(s.tx, row.id), today);
}

// ------------------------------------------------------------------------------- for joining

export interface OnboardingStatus {
  caseId: string;
  applicationId: string;
  personId: string;
  status: CaseState;
  /** Every applicable item is accepted or promised: joining can go ahead. */
  verified: boolean;
  verifiedAt: string | null;
  itemsTotal: number;
  itemsAccepted: number;
  /** Mandatory documents promised for after joining, with their due dates. */
  toFollow: { key: string; label: string; dueDate: string | null }[];
}

/**
 * Where the onboarding of an application stands, for joining (WP-18). Null when there is no case.
 * Needs `onboarding.case.read` in scope; the person record named here is the one to turn into the
 * employee's record.
 */
export async function onboardingStatusFor(
  s: ScopedSession,
  applicationId: string,
): Promise<OnboardingStatus | null> {
  requirePermission(s, p['onboarding.case.read']);
  const scope = await s.where(onboardingCasesResource, p['onboarding.case.read']);
  const [row] = await s.tx
    .select()
    .from(onboardingCases)
    .where(and(scope, eq(onboardingCases.applicationId, applicationId)));
  if (!row) return null;
  const items = await loadItems(s.tx, row.id);
  const counted = items.filter((i) => i.mandatory || i.status !== 'not_started');
  return {
    caseId: row.id,
    applicationId: row.applicationId,
    personId: row.personId,
    status: row.status as CaseState,
    verified: row.status === 'verified',
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    itemsTotal: counted.length,
    itemsAccepted: counted.filter((i) => i.status === 'accepted').length,
    toFollow: items
      .filter((i) => i.status === 'to_follow')
      .map((i) => ({ key: i.key, label: i.label, dueDate: i.toFollowDue })),
  };
}

export async function caseIdForApplication(
  s: ScopedSession,
  applicationId: string,
): Promise<string | null> {
  requirePermission(s, p['onboarding.case.read']);
  const scope = await s.where(onboardingCasesResource, p['onboarding.case.read']);
  const [row] = await s.tx
    .select({ id: onboardingCases.id })
    .from(onboardingCases)
    .where(and(scope, eq(onboardingCases.applicationId, applicationId)));
  return row?.id ?? null;
}

// ------------------------------------------------------------------------------- by hand

/**
 * HR starts a case by hand for an accepted offer that has none (for example one accepted before
 * onboarding existed). Needs `onboarding.case.manage` and the application in scope.
 */
export async function startCase(s: ScopedSession, applicationId: string): Promise<OpenCaseResult> {
  requireStaff(s);
  requirePermission(s, p['onboarding.case.manage']);
  const scope = await s.where(applicationsResource, p['onboarding.case.manage']);
  const [app] = await s.tx
    .select({ id: applications.id })
    .from(applications)
    .where(and(scope, eq(applications.id, applicationId)));
  if (!app) throw new NotFoundError();
  const [offer] = await s.tx
    .select({ state: offers.state })
    .from(offers)
    .where(eq(offers.applicationId, applicationId));
  if (!offer || offer.state !== 'accepted')
    throw new ConflictError('errors.onboarding.offerNotAccepted');
  return openCase(s, applicationId, 'hr');
}

/** Adds the items that became applicable (a changed checklist, a changed answer). HR only. */
export async function refreshChecklist(
  s: ScopedSession,
  caseId: string,
): Promise<{ added: number }> {
  const access = await staffAccess(s, caseId, p['onboarding.case.manage'], { lock: true });
  const today = await sessionToday(s);
  const added = await syncItems(s, access.row, today);
  if (added > 0) {
    await addEvent(s, { caseId, kind: 'checklist_refreshed', detail: { added } });
    await auditCase(s, caseId, 'onboarding.case.checklist_refresh', { added });
    await recomputeCase(s, caseId);
  }
  return { added };
}

/**
 * Closes a case (the offer was withdrawn, the person will not join). The reason is kept in history.
 * Says whether this call closed it: false when it was already cancelled.
 */
export async function cancelCase(
  s: ScopedSession,
  caseId: string,
  reason: string,
): Promise<boolean> {
  const access = await staffAccess(s, caseId, p['onboarding.case.manage'], { lock: true });
  const text = reason.trim();
  if (text.length < 5 || text.length > 300)
    throw new ValidationError('errors.onboarding.reasonRequired');
  if (access.row.status === 'cancelled') return false;
  await s.tx
    .update(onboardingCases)
    .set({ status: 'cancelled', updatedBy: s.actor.userId })
    .where(eq(onboardingCases.id, caseId));
  await cancelKitSigning(s, caseId);
  await addEvent(s, {
    caseId,
    kind: 'status_cancelled',
    reason: text,
    detail: { from: access.row.status },
  });
  await auditCase(
    s,
    caseId,
    'onboarding.case.cancel',
    { reasonGiven: true },
    { status: access.row.status },
    { status: 'cancelled' },
  );
  return true;
}

/** Undoes a cancellation made by mistake: the case goes back to where it stood. */
export async function reopenCase(s: ScopedSession, caseId: string, reason: string): Promise<void> {
  const access = await staffAccess(s, caseId, p['onboarding.case.manage'], { lock: true });
  if (access.row.status !== 'cancelled') return;
  const [cancelled] = await s.tx
    .select({ detail: onboardingEvents.detail })
    .from(onboardingEvents)
    .where(and(eq(onboardingEvents.caseId, caseId), eq(onboardingEvents.kind, 'status_cancelled')))
    .orderBy(desc(onboardingEvents.createdAt))
    .limit(1);
  const to = (cancelled?.detail as { from?: CaseState } | null)?.from ?? 'open';
  await s.tx
    .update(onboardingCases)
    .set({ status: to, updatedBy: s.actor.userId })
    .where(eq(onboardingCases.id, caseId));
  await addEvent(s, { caseId, kind: `status_${to}`, reason, detail: { from: 'cancelled' } });
  await auditCase(
    s,
    caseId,
    'onboarding.case.reopen_cancelled',
    { reasonGiven: true },
    { status: 'cancelled' },
    { status: to },
  );
}
