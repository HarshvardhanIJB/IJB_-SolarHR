import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  absenceCases,
  absenceDeliveries,
  absenceDispatches,
  absenceEvents,
  absenceNotices,
  documents,
  exitCases,
  people,
  users,
  ABSENCE_LIVE_STAGES,
  type AbsenceCaseRow,
  type AbsenceDeliveryOutcome,
  type AbsencePayChoiceRow,
  type AbsenceTerms,
} from '@solarhr/db';
import { AccessDeniedError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { owedOfCases, type OwedMonth, type OwedState } from '@solarhr/module-settlements';
import { ABSENCE_ADDRESS_SEAL, ABSENCE_REPLY_SEAL } from '../constants';
import { can, myPersonId, orgToday, requireUser, trustedSession, unsealJson } from '../context';
import { caseRow, liveCaseOf } from '../load';
import { offboardingPermissions as p } from '../permissions';
import { monthOf, noticeProgress } from '../pure/absence';
import { addDays, monthEnd } from '../pure/dates';
import { isOwnResignation } from '../pure/stages';
import { enquiryOf, type EnquiryView } from './enquiry';
import { payChoicesOf } from './pay';
import {
  absenceResource,
  absenceRow,
  absentDays,
  noticesOf,
  repliesOf,
  isSentBack,
} from './shared';

/*
 * Reading cases. HR sees the whole case as one dated trail; the person sees only the notices sent to
 * them and their own replies.
 */

export interface AbsenceListRow {
  id: string;
  personName: string;
  stage: string;
  openedOn: string;
  absentFrom: string;
  noticesSent: number;
  noticesPlanned: number;
  /** Months of the absence no pay run has paid. */
  owed: OwedMonthView[];
}

export interface OwedMonthView {
  /** `YYYY-MM`. */
  month: string;
  /** Its run not yet locked; locked without them with days to pay; or what is due is not known. */
  state: OwedState;
  /** Paid days by the month's close record. */
  days: number;
  /** Days with no attendance record. */
  unknown: number;
}

const owedView = (o: OwedMonth): OwedMonthView => ({
  month: o.month.slice(0, 7),
  state: o.state,
  days: o.days,
  unknown: o.unknown,
});

export async function listAbsenceCases(
  s: ScopedSession,
  input: { open: boolean },
): Promise<AbsenceListRow[]> {
  if (!can(s, p['offboarding.absence.read'])) throw new AccessDeniedError();
  const rows = await s.list(absenceResource, {
    where: input.open
      ? inArray(absenceCases.stage, [...ABSENCE_LIVE_STAGES])
      : inArray(absenceCases.stage, ['returned', 'resigned', 'abandoned', 'superseded']),
    orderBy: [desc(absenceCases.openedOn), asc(absenceCases.id)],
    limit: 500,
  });
  // Nobody reads HR's side of a case about themself, in a list as on its screen.
  const own = await myPersonId(s);
  const others = rows.filter((r) => r.personId !== own);
  if (others.length === 0) return [];
  const t = trustedSession(s);
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(
          people.id,
          others.map((r) => r.personId),
        ),
      ),
    );
  const notices = await t.tx
    .select({ caseId: absenceNotices.caseId, replyDueOn: absenceNotices.replyDueOn })
    .from(absenceNotices)
    .where(
      and(
        eq(absenceNotices.orgId, s.actor.orgId),
        inArray(
          absenceNotices.caseId,
          others.map((r) => r.id),
        ),
      ),
    );
  const owed = await owedOfCases(t, others);
  return others.map((r) => ({
    owed: owed.filter((o) => o.caseId === r.id).map(owedView),
    id: r.id,
    personName: names.find((n) => n.id === r.personId)?.name ?? '',
    stage: r.stage,
    openedOn: r.openedOn,
    absentFrom: r.absentFrom,
    noticesSent: notices.filter((n) => n.caseId === r.id && n.replyDueOn).length,
    noticesPlanned: r.noticePlan.length,
  }));
}

export interface TrailEntry {
  at: string;
  kind: string;
  /** The date the act itself bears (posted on, received on), when it differs from when recorded. */
  on: string | null;
  by: string | null;
  detail: Record<string, string>;
  documentId: string | null;
}

export interface DispatchView {
  id: string;
  channel: string;
  sentOn: string;
  /** Null when the sealed address cannot be opened. */
  address: string | null;
  trackingNumber: string | null;
  witness: string | null;
  /** E-mail only: whether anything was queued. */
  queued: boolean | null;
  proofDocumentId: string | null;
  /** The version filed when it was recorded, which is the one shown. */
  proofVersionId: string | null;
  /** The file has been replaced since. */
  proofChanged: boolean;
  delivery: { outcome: AbsenceDeliveryOutcome; on: string } | null;
  /**
   * False for the product's own e-mail (queued, not delivered) and, where the reply time runs from
   * delivery, for a post that came back.
   */
  counts: boolean;
}

export interface NoticeView {
  id: string;
  step: number;
  template: string;
  status: string;
  /** Why the letter could not be made: a code, never a message. */
  failureReason: string | null;
  documentId: string | null;
  versionId: string | null;
  madeOn: string | null;
  replyDueOn: string | null;
  dispatches: DispatchView[];
}

export interface ReplyView {
  id: string;
  receivedOn: string;
  way: string;
  text: string;
  unreadable: boolean;
  documentId: string | null;
  versionId: string | null;
  changed: boolean;
}

export interface PayMonthView {
  month: string;
  /** The approved choice, which is the only one the pay run acts on. */
  choice: string | null;
  reason: string | null;
  workedDays: boolean;
  waiting: {
    id: string;
    choice: string;
    reason: string;
    sentBack: boolean;
    mine: boolean;
  } | null;
}

export interface AbsenceView {
  id: string;
  personId: string;
  personName: string;
  stage: string;
  outcome: string | null;
  outcomeOn: string | null;
  note: string | null;
  openedOn: string;
  absentFrom: string;
  lastAttendedOn: string;
  closedOn: string | null;
  exitCaseId: string | null;
  exitStage: string | null;
  approvalRequestId: string | null;
  /** The company's answers as they stood when the case opened. */
  terms: AbsenceTerms;
  confirmedLastDay: string | null;
  lastDayReason: string | null;
  resignationReplyId: string | null;
  /** The last day of a resignation the person sent from their own sign-in, still standing. */
  ownResignation: string | null;
  /** A return the approver sent back, waiting to be amended. */
  returnSentBack: boolean;
  plan: { step: number; template: string; replyDays: number }[];
  notices: NoticeView[];
  replies: ReplyView[];
  days: { date: string; state: string }[];
  payMonths: PayMonthView[];
  /** Null where the case's policy holds no domestic enquiry: the step is not shown. */
  enquiry: { record: EnquiryView | null; canRecord: boolean } | null;
  /** Months of the absence no pay run has paid. */
  owed: OwedMonthView[];
  trail: TrailEntry[];
  progress: {
    nextStep: number | null;
    canPrepare: boolean;
    waitUntil: string | null;
    complete: boolean;
  };
  today: string;
  /** `lossOfPay`: may record it, which paying the days worked does. */
  can: {
    notice: boolean;
    decide: boolean;
    approve: boolean;
    resubmit: boolean;
    askPay: boolean;
    approvePay: boolean;
    lossOfPay: boolean;
  };
}

/**
 * One sealed value opened on its own: one that cannot be is said as such (and logged), and never
 * blanks the rest of the case.
 */
async function opened(
  s: ScopedSession,
  seal: string,
  value: string,
  id: string,
): Promise<string | null> {
  try {
    return await unsealJson<string>(s, seal, value);
  } catch (error) {
    console.warn(`[offboarding] sealed value of ${id} not opened: ${(error as Error).name}`);
    return null;
  }
}

/** Which of these documents now has a later version than the one pinned. */
async function replaced(
  s: ScopedSession,
  pinned: { documentId: string | null; versionId: string | null }[],
): Promise<Set<string>> {
  const ids = pinned.flatMap((x) => (x.documentId && x.versionId ? [x.documentId] : []));
  if (ids.length === 0) return new Set();
  const current = await trustedSession(s)
    .tx.select({ id: documents.id, versionId: documents.currentVersionId })
    .from(documents)
    .where(and(eq(documents.orgId, s.actor.orgId), inArray(documents.id, ids)));
  return new Set(
    pinned.flatMap((x) =>
      x.versionId && current.some((d) => d.id === x.documentId && d.versionId !== x.versionId)
        ? [x.versionId]
        : [],
    ),
  );
}

async function noticeViews(s: ScopedSession, row: AbsenceCaseRow): Promise<NoticeView[]> {
  const notices = await noticesOf(s, row.id);
  const t = trustedSession(s);
  const sent = await t.tx
    .select()
    .from(absenceDispatches)
    .where(and(eq(absenceDispatches.orgId, s.actor.orgId), eq(absenceDispatches.caseId, row.id)))
    .orderBy(asc(absenceDispatches.createdAt));
  const deliveries = await t.tx
    .select()
    .from(absenceDeliveries)
    .where(and(eq(absenceDeliveries.orgId, s.actor.orgId), eq(absenceDeliveries.caseId, row.id)));
  const changed = await replaced(
    s,
    sent.map((d) => ({ documentId: d.proofDocumentId, versionId: d.proofVersionId })),
  );
  const out: NoticeView[] = [];
  for (const n of notices) {
    const dispatches: DispatchView[] = [];
    for (const d of sent.filter((x) => x.noticeId === n.id)) {
      const delivery = deliveries.find((x) => x.dispatchId === d.id);
      const cameBack = delivery?.outcome === 'returned' && row.terms.replyClockFrom === 'delivery';
      dispatches.push({
        id: d.id,
        channel: d.channel,
        sentOn: d.sentOn,
        address: await opened(s, ABSENCE_ADDRESS_SEAL, d.addressEnc, d.id),
        trackingNumber: d.trackingNumber,
        witness: d.witness,
        queued: d.channel === 'email' ? (d.queuedCount ?? 0) > 0 : null,
        proofDocumentId: d.proofDocumentId,
        proofVersionId: d.proofVersionId,
        proofChanged: !!d.proofVersionId && changed.has(d.proofVersionId),
        delivery: delivery ? { outcome: delivery.outcome, on: delivery.on } : null,
        counts: d.channel !== 'email' && !cameBack,
      });
    }
    out.push({
      id: n.id,
      step: n.step,
      template: n.template,
      status: n.status,
      failureReason: n.failureReason,
      documentId: n.documentId,
      versionId: n.versionId,
      madeOn: n.madeOn,
      replyDueOn: n.replyDueOn,
      dispatches,
    });
  }
  return out;
}

async function replyViews(s: ScopedSession, caseId: string): Promise<ReplyView[]> {
  const replies = await repliesOf(s, caseId);
  const changed = await replaced(s, replies);
  const out: ReplyView[] = [];
  for (const r of replies) {
    const text = await opened(s, ABSENCE_REPLY_SEAL, r.textEnc, r.id);
    out.push({
      id: r.id,
      receivedOn: r.receivedOn,
      way: r.way,
      text: text ?? '',
      unreadable: text === null,
      documentId: r.documentId,
      versionId: r.versionId,
      changed: !!r.versionId && changed.has(r.versionId),
    });
  }
  return out;
}

/** Every act on the case, oldest first, with the notice and reply facts on their entries. */
async function trailOf(
  s: ScopedSession,
  row: AbsenceCaseRow,
  notices: NoticeView[],
): Promise<TrailEntry[]> {
  const t = trustedSession(s);
  const events = await t.tx
    .select()
    .from(absenceEvents)
    .where(and(eq(absenceEvents.orgId, s.actor.orgId), eq(absenceEvents.caseId, row.id)))
    .orderBy(asc(absenceEvents.createdAt), asc(absenceEvents.id));
  const ids = events.map((e) => e.actorId).filter((x): x is string => !!x);
  const names = ids.length
    ? await t.tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, ids)))
    : [];
  // The n-th "sent" entry of a step is its n-th counting dispatch; the same for queued e-mail.
  const taken = new Map<string, number>();
  const replies = await repliesOf(s, row.id);
  return events.map((e) => {
    const detail: Record<string, string> = {};
    let on: string | null = null;
    if (
      e.action === 'notice_sent' ||
      e.action === 'notice_email_queued' ||
      e.action === 'notice_email_not_sent'
    ) {
      const counts = e.action === 'notice_sent';
      const key = `${e.comment}:${counts}`;
      const index = taken.get(key) ?? 0;
      taken.set(key, index + 1);
      const notice = notices.find((n) => String(n.step) === e.comment);
      const d = notice?.dispatches.filter((x) => (x.channel !== 'email') === counts)[index];
      detail['step'] = e.comment ?? '';
      if (d) {
        on = d.sentOn;
        detail['channel'] = d.channel;
        if (d.address) detail['address'] = d.address;
        if (d.trackingNumber) detail['tracking'] = d.trackingNumber;
        if (d.witness) detail['witness'] = d.witness;
        if (counts && notice?.replyDueOn) detail['replyDueOn'] = notice.replyDueOn;
      }
    } else if (
      e.action === 'notice_prepared' ||
      e.action === 'notice_delivered' ||
      e.action === 'notice_returned'
    )
      detail['step'] = e.comment ?? '';
    else if (e.action === 'reply') {
      const reply = replies.find((r) => r.documentId === e.documentId);
      if (reply) {
        on = reply.receivedOn;
        detail['way'] = reply.way;
      }
    } else if (e.comment) detail['comment'] = e.comment;
    return {
      at: e.createdAt.toISOString(),
      kind: e.action,
      on,
      by: names.find((n) => n.id === e.actorId)?.name ?? null,
      detail,
      documentId: e.documentId,
    };
  });
}

/** The pay months the case touches, up to the present one, with what was approved and what waits. */
async function payMonths(
  s: ScopedSession,
  row: AbsenceCaseRow,
  today: string,
): Promise<PayMonthView[]> {
  const choices = await payChoicesOf(s, row.id);
  const until = row.closedOn ?? today;
  const out: PayMonthView[] = [];
  for (let month = monthOf(row.absentFrom); month <= until; month = addDays(monthEnd(month), 1)) {
    const of = (status: AbsencePayChoiceRow['status']) =>
      choices.find((c) => c.month === month && c.status === status);
    const approved = of('approved');
    const pending = of('pending');
    out.push({
      month: month.slice(0, 7),
      choice: approved?.choice ?? null,
      reason: approved?.reason ?? null,
      workedDays: row.lastAttendedOn >= month,
      waiting: pending
        ? {
            id: pending.id,
            choice: pending.choice,
            reason: pending.reason,
            sentBack:
              !!pending.approvalRequestId && (await isSentBack(s, pending.approvalRequestId)),
            mine: pending.chosenBy === s.actor.userId,
          }
        : null,
    });
  }
  return out;
}

export async function getAbsenceCase(s: ScopedSession, caseId: string): Promise<AbsenceView> {
  if (!can(s, p['offboarding.absence.read'])) throw new AccessDeniedError();
  const row = await absenceRow(s, caseId);
  const scope = {
    orgId: s.actor.orgId,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    personId: row.personId,
  };
  if (!(await s.allows(absenceResource, p['offboarding.absence.read'], scope)))
    throw new NotFoundError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const t = trustedSession(s);
  const [person] = await t.tx
    .select({ name: people.fullName, userId: people.userId })
    .from(people)
    .where(eq(people.id, row.personId));
  // Nobody reads HR's side of a case about themself.
  if (person?.userId === s.actor.userId) throw new NotFoundError();
  const notices = await noticeViews(s, row);
  const returnSentBack =
    row.stage === 'deciding' &&
    row.outcome === 'returned' &&
    !!row.approvalRequestId &&
    (await isSentBack(s, row.approvalRequestId));
  const [exit] = row.exitCaseId
    ? await t.tx
        .select({ stage: exitCases.stage })
        .from(exitCases)
        .where(eq(exitCases.id, row.exitCaseId))
    : [];
  const progress = noticeProgress(row.noticePlan, notices, today);
  const open = row.stage === 'open';
  const standing = open ? await liveCaseOf(s, row.employmentId) : null;
  const theirs = standing ? await caseRow(s, standing.id) : null;
  return {
    id: row.id,
    personId: row.personId,
    personName: person?.name ?? '',
    stage: row.stage,
    outcome: row.outcome,
    outcomeOn: row.outcomeOn,
    note: row.note,
    openedOn: row.openedOn,
    absentFrom: row.absentFrom,
    lastAttendedOn: row.lastAttendedOn,
    closedOn: row.closedOn,
    exitCaseId: row.exitCaseId,
    exitStage: exit?.stage ?? null,
    approvalRequestId: row.approvalRequestId,
    terms: row.terms,
    confirmedLastDay: row.confirmedLastDay,
    lastDayReason: row.lastDayReason,
    resignationReplyId: row.resignationReplyId,
    returnSentBack,
    ownResignation:
      theirs && isOwnResignation(theirs) && theirs.stage !== 'proposed'
        ? theirs.proposedLastDay
        : null,
    plan: row.noticePlan,
    notices,
    replies: await replyViews(s, row.id),
    // From the last attended day, so that a day nothing is known of before the spell is shown too.
    days: await absentDays(
      s,
      row.personId,
      addDays(row.lastAttendedOn, 1),
      addDays(row.closedOn ?? today, -1),
    ),
    payMonths: await payMonths(s, row, today),
    enquiry:
      row.terms.enquiry === 'required'
        ? {
            record: await enquiryOf(s, row),
            canRecord: row.stage === 'open' && can(s, p['offboarding.absence.decide']),
          }
        : null,
    owed: (await owedOfCases(t, [row])).map(owedView),
    trail: await trailOf(s, row, notices),
    progress: {
      nextStep: progress.next?.step ?? null,
      canPrepare: open && progress.canPrepare,
      waitUntil: progress.waitUntil,
      complete: progress.complete,
    },
    today,
    can: {
      notice: open && can(s, p['offboarding.absence.notice']),
      decide: open && can(s, p['offboarding.absence.decide']),
      approve:
        row.stage === 'deciding' && !returnSentBack && can(s, p['offboarding.absence.approve']),
      resubmit: returnSentBack && can(s, p['offboarding.absence.decide']),
      askPay: (open || row.stage === 'deciding') && can(s, p['offboarding.absence.decide']),
      approvePay: can(s, p['offboarding.absence.approve']),
      lossOfPay: can(s, 'leave.lop.manage'),
    },
  };
}

export interface MyAbsence {
  id: string;
  open: boolean;
  absentFrom: string;
  notices: {
    step: number;
    documentId: string;
    versionId: string | null;
    sentOn: string;
    replyDueOn: string | null;
  }[];
  replies: ReplyView[];
}

/** What the person themself sees: the notices sent to them and their own replies, nothing else. */
export async function myAbsence(s: ScopedSession): Promise<MyAbsence[]> {
  requireUser(s);
  if (!can(s, p['offboarding.exit.own'])) throw new AccessDeniedError();
  const personId = await myPersonId(s);
  if (!personId) return [];
  const rows = await trustedSession(s)
    .tx.select()
    .from(absenceCases)
    .where(and(eq(absenceCases.orgId, s.actor.orgId), eq(absenceCases.personId, personId)))
    .orderBy(desc(absenceCases.openedOn));
  const out: MyAbsence[] = [];
  for (const row of rows) {
    const notices = (await noticeViews(s, row)).flatMap((n) =>
      n.documentId && n.dispatches.length > 0
        ? [
            {
              step: n.step,
              documentId: n.documentId,
              versionId: n.versionId,
              sentOn: (
                n.dispatches.find((d) => d.counts && d.delivery?.outcome !== 'returned') ??
                n.dispatches.find((d) => d.counts) ??
                n.dispatches[0]!
              ).sentOn,
              replyDueOn: n.replyDueOn,
            },
          ]
        : [],
    );
    // Their own words only: what HR typed about a reply, and HR's note of a call, stay HR's. A case
    // in which nothing was sent and nothing replied is HR's own, so far.
    const replies = (await replyViews(s, row.id)).map((r) => ({
      ...r,
      text: r.way === 'self' ? r.text : '',
      documentId: r.way === 'phone' ? null : r.documentId,
      versionId: r.way === 'phone' ? null : r.versionId,
    }));
    if (notices.length === 0 && replies.length === 0) continue;
    out.push({
      id: row.id,
      open: row.stage === 'open' || row.stage === 'deciding',
      absentFrom: row.absentFrom,
      notices,
      replies,
    });
  }
  return out;
}

/**
 * A short-lived link to a document of a case: HR with the right to read the case, any of its
 * documents; the person, the notices sent to them and their own replies.
 */
export async function absenceDocumentLink(
  s: ScopedSession,
  input: { caseId: string; documentId: string; versionId?: string | undefined },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  requireUser(s);
  const mine = await myPersonId(s);
  const row = await absenceRow(s, input.caseId);
  // What may be opened, each at the version the case recorded.
  const allowed: { documentId: string | null; versionId: string | null }[] = [];
  if (mine === row.personId) {
    const view = (await myAbsence(s)).find((c) => c.id === row.id);
    allowed.push(...(view?.notices ?? []), ...(view?.replies ?? []));
  } else {
    const view = await getAbsenceCase(s, row.id);
    allowed.push(
      ...view.notices,
      ...view.notices.flatMap((n) =>
        n.dispatches.map((d) => ({ documentId: d.proofDocumentId, versionId: d.proofVersionId })),
      ),
      ...view.replies,
      ...(view.enquiry?.record ? [view.enquiry.record] : []),
      ...(view.enquiry?.record?.chargeSheet ? [view.enquiry.record.chargeSheet] : []),
      // Records that only the trail names (decisions), which have one version.
      ...view.trail.map((e) => ({ documentId: e.documentId, versionId: null })),
    );
  }
  const of = allowed.filter((a) => a.documentId === input.documentId);
  const found = input.versionId ? of.find((a) => a.versionId === input.versionId) : of[0];
  if (!found) throw new NotFoundError();
  const link = await requestDownload(
    trustedSession(s),
    input.documentId,
    found.versionId ? { versionId: found.versionId } : {},
    deps,
  );
  await s.audit({
    action: 'offboarding.absence.document_opened',
    entityType: 'offboarding.absence_case',
    entityId: row.id,
    metadata: { documentId: input.documentId },
  });
  return { url: link.url, fileName: link.fileName };
}
