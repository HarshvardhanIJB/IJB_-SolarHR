import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  absenceCases,
  absenceDispatches,
  absenceEvents,
  absenceNotices,
  exitCases,
  people,
  users,
  ABSENCE_LIVE_STAGES,
  type AbsenceCaseRow,
} from '@solarhr/db';
import { AccessDeniedError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { ABSENCE_ADDRESS_SEAL, ABSENCE_REPLY_SEAL } from '../constants';
import { can, myPersonId, orgToday, requireUser, trustedSession, unsealJson } from '../context';
import { offboardingPermissions as p } from '../permissions';
import { monthOf, noticeProgress } from '../pure/absence';
import { addDays, monthEnd } from '../pure/dates';
import { payChoicesOf } from './pay';
import { absenceResource, absenceRow, absentDays, noticesOf, repliesOf } from './shared';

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
}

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
  return others.map((r) => ({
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

export interface NoticeView {
  id: string;
  step: number;
  template: string;
  status: string;
  documentId: string | null;
  replyDueOn: string | null;
  dispatches: {
    channel: string;
    sentOn: string;
    address: string;
    trackingNumber: string | null;
    witness: string | null;
    proofDocumentId: string | null;
    /** False for the product's own e-mail: queued, not delivered, and it counts for nothing. */
    counts: boolean;
  }[];
}

export interface ReplyView {
  receivedOn: string;
  way: string;
  text: string;
  documentId: string | null;
}

export interface PayMonthView {
  month: string;
  choice: string | null;
  reason: string | null;
  workedDays: boolean;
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
  plan: { step: number; template: string; replyDays: number }[];
  notices: NoticeView[];
  replies: ReplyView[];
  days: { date: string; state: string }[];
  payMonths: PayMonthView[];
  trail: TrailEntry[];
  progress: {
    nextStep: number | null;
    canPrepare: boolean;
    waitUntil: string | null;
    complete: boolean;
  };
  today: string;
  /** `lossOfPay`: may record it, which paying the days worked does. */
  can: { notice: boolean; decide: boolean; approve: boolean; lossOfPay: boolean };
}

async function noticeViews(s: ScopedSession, caseId: string): Promise<NoticeView[]> {
  const notices = await noticesOf(s, caseId);
  const sent = await trustedSession(s)
    .tx.select()
    .from(absenceDispatches)
    .where(and(eq(absenceDispatches.orgId, s.actor.orgId), eq(absenceDispatches.caseId, caseId)))
    .orderBy(asc(absenceDispatches.createdAt));
  const out: NoticeView[] = [];
  for (const n of notices) {
    const dispatches = [];
    for (const d of sent.filter((x) => x.noticeId === n.id))
      dispatches.push({
        channel: d.channel,
        sentOn: d.sentOn,
        address: await unsealJson<string>(s, ABSENCE_ADDRESS_SEAL, d.addressEnc),
        trackingNumber: d.trackingNumber,
        witness: d.witness,
        proofDocumentId: d.proofDocumentId,
        counts: d.channel !== 'email',
      });
    out.push({
      id: n.id,
      step: n.step,
      template: n.template,
      status: n.status,
      documentId: n.documentId,
      replyDueOn: n.replyDueOn,
      dispatches,
    });
  }
  return out;
}

async function replyViews(s: ScopedSession, caseId: string): Promise<ReplyView[]> {
  const out: ReplyView[] = [];
  for (const r of await repliesOf(s, caseId))
    out.push({
      receivedOn: r.receivedOn,
      way: r.way,
      text: await unsealJson<string>(s, ABSENCE_REPLY_SEAL, r.textEnc),
      documentId: r.documentId,
    });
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
    if (e.action === 'notice_sent' || e.action === 'notice_email_queued') {
      const counts = e.action === 'notice_sent';
      const key = `${e.comment}:${counts}`;
      const index = taken.get(key) ?? 0;
      taken.set(key, index + 1);
      const notice = notices.find((n) => String(n.step) === e.comment);
      const d = notice?.dispatches.filter((x) => x.counts === counts)[index];
      detail['step'] = e.comment ?? '';
      if (d) {
        on = d.sentOn;
        detail['channel'] = d.channel;
        detail['address'] = d.address;
        if (d.trackingNumber) detail['tracking'] = d.trackingNumber;
        if (d.witness) detail['witness'] = d.witness;
        if (counts && notice?.replyDueOn) detail['replyDueOn'] = notice.replyDueOn;
      }
    } else if (e.action === 'notice_prepared') detail['step'] = e.comment ?? '';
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

/** The pay months the case touches, up to the present one, with HR's choice for each. */
async function payMonths(
  s: ScopedSession,
  row: AbsenceCaseRow,
  today: string,
): Promise<PayMonthView[]> {
  const choices = await payChoicesOf(s, row.id);
  const until = row.closedOn ?? today;
  const out: PayMonthView[] = [];
  for (let month = monthOf(row.absentFrom); month <= until; month = addDays(monthEnd(month), 1)) {
    const choice = choices.find((c) => c.month === month);
    out.push({
      month: month.slice(0, 7),
      choice: choice?.choice ?? null,
      reason: choice?.reason ?? null,
      workedDays: row.lastAttendedOn >= month,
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
  const notices = await noticeViews(s, row.id);
  const [exit] = row.exitCaseId
    ? await t.tx
        .select({ stage: exitCases.stage })
        .from(exitCases)
        .where(eq(exitCases.id, row.exitCaseId))
    : [];
  const progress = noticeProgress(row.noticePlan, notices, today);
  const open = row.stage === 'open';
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
    plan: row.noticePlan,
    notices,
    replies: await replyViews(s, row.id),
    days: await absentDays(s, row.personId, row.absentFrom, addDays(row.closedOn ?? today, -1)),
    payMonths: await payMonths(s, row, today),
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
      approve: row.stage === 'deciding' && can(s, p['offboarding.absence.approve']),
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
    const notices = (await noticeViews(s, row.id)).flatMap((n) =>
      n.documentId && n.dispatches.length > 0
        ? [
            {
              step: n.step,
              documentId: n.documentId,
              sentOn: n.dispatches.find((d) => d.counts)?.sentOn ?? n.dispatches[0]!.sentOn,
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
  input: { caseId: string; documentId: string },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  requireUser(s);
  const mine = await myPersonId(s);
  const row = await absenceRow(s, input.caseId);
  let allowed: string[];
  if (mine === row.personId) {
    const view = (await myAbsence(s)).find((c) => c.id === row.id);
    allowed = [
      ...(view?.notices.map((n) => n.documentId) ?? []),
      ...(view?.replies.flatMap((r) => (r.documentId ? [r.documentId] : [])) ?? []),
    ];
  } else {
    const view = await getAbsenceCase(s, row.id);
    allowed = [
      ...view.notices.flatMap((n) => [
        ...(n.documentId ? [n.documentId] : []),
        ...n.dispatches.flatMap((d) => (d.proofDocumentId ? [d.proofDocumentId] : [])),
      ]),
      ...view.replies.flatMap((r) => (r.documentId ? [r.documentId] : [])),
      ...view.trail.flatMap((e) => (e.documentId ? [e.documentId] : [])),
    ];
  }
  if (!allowed.includes(input.documentId)) throw new NotFoundError();
  const link = await requestDownload(trustedSession(s), input.documentId, {}, deps);
  await s.audit({
    action: 'offboarding.absence.document_opened',
    entityType: 'offboarding.absence_case',
    entityId: row.id,
    metadata: { documentId: input.documentId },
  });
  return { url: link.url, fileName: link.fileName };
}
