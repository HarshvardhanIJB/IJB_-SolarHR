import { and, eq, inArray } from '@solarhr/db/orm';
import { absenceCases, ABSENCE_LIVE_STAGES, type ExitCaseRow } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  attendedNotice,
  noticeAmount,
  readSettlementPolicy,
  rulesBook,
} from '@solarhr/module-settlements';
import { ABSENCE_REPLY_SEAL } from '../constants';
import { can, casesResource, trustedSession } from '../context';
import { offboardingPermissions as p } from '../permissions';
import { enquiryOf, type EnquiryView } from './enquiry';
import { opened, repliesOf } from './shared';

/*
 * What the approver of an exit that came from an absence is shown before deciding: the last working
 * day and why it was changed, every reply on the case (the one a resignation rests on marked), how
 * notice is treated and what it comes to, or how much of it was served.
 */

export interface ExitAbsence {
  caseId: string;
  lastAttendedOn: string;
  lastDayReason: string | null;
  replies: { receivedOn: string; way: string; text: string; cited: boolean }[];
  /** Raised from the case: notice follows the absence policy, never the approver. */
  unserved: {
    recover: boolean;
    days: number;
    /** Paise as text; null when it cannot be worked out yet, or is hidden. */
    amount: string | null;
    /** The viewer may not reveal salary figures: the amount is about a month's pay. */
    amountHidden: boolean;
    gratuityForfeited: boolean;
  } | null;
  /** A resignation during the absence, not yet approved: notice served so far. */
  attended: { served: number; absent: number; toCome: number; unknown: string[] } | null;
  /** The count kept when it was approved, which the settlement uses. */
  approvedServed: number | null;
  /** The domestic enquiry, where the case's policy holds one. */
  enquiry: EnquiryView | null;
}

/**
 * The case that decides how this exit is counted: the one it was raised from or linked to, and, for
 * a resignation nobody has linked yet, the case still open (it is counted by attendance all the
 * same).
 */
async function caseBehind(s: ScopedSession, row: ExitCaseRow) {
  const t = trustedSession(s);
  const [linked] = await t.tx
    .select()
    .from(absenceCases)
    .where(and(eq(absenceCases.orgId, s.actor.orgId), eq(absenceCases.exitCaseId, row.id)))
    .limit(1);
  if (linked) return linked;
  const undecided = row.stage === 'pending' || row.stage === 'sent_back';
  if (row.noticeUnserved || row.reason !== 'resignation' || !undecided) return null;
  const [open] = await t.tx
    .select()
    .from(absenceCases)
    .where(
      and(
        eq(absenceCases.orgId, s.actor.orgId),
        eq(absenceCases.employmentId, row.employmentId),
        inArray(absenceCases.stage, [...ABSENCE_LIVE_STAGES]),
      ),
    )
    .limit(1);
  return open ?? null;
}

/**
 * The days of notice counted served for a resignation that is counted by attendance, for every
 * screen that states notice; null where the calendar is what counts.
 */
export async function countedForExit(
  s: ScopedSession,
  row: ExitCaseRow,
): Promise<{ served: number; unknown: number } | null> {
  if (row.noticeUnserved || row.reason !== 'resignation') return null;
  if (row.stage !== 'pending' && row.stage !== 'sent_back')
    return row.noticeByAttendance && row.noticeServedAtApproval !== null
      ? { served: row.noticeServedAtApproval, unknown: 0 }
      : null;
  if (!row.noticeByAttendance && !(await caseBehind(s, row))) return null;
  const counted = await attendedNotice(s, {
    personId: row.personId,
    from: row.noticeStart,
    to: row.approvedLastDay ?? row.proposedLastDay,
  });
  return { served: counted.served, unknown: counted.unknown.length };
}

export async function exitAbsence(s: ScopedSession, row: ExitCaseRow): Promise<ExitAbsence | null> {
  const undecided = row.stage === 'pending' || row.stage === 'sent_back';
  const resignation = !row.noticeUnserved && row.reason === 'resignation';
  const found = await caseBehind(s, row);
  if (!found) return null;
  const scope = {
    orgId: s.actor.orgId,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    personId: row.personId,
  };
  const approves =
    can(s, p['offboarding.case.approve']) &&
    (await s.allows(casesResource, p['offboarding.case.approve'], scope));
  const reads =
    can(s, p['offboarding.absence.read']) &&
    (await s.allows(casesResource, p['offboarding.case.read'], scope));
  if (!approves && !reads) return null;

  const replies = [];
  for (const r of await repliesOf(s, found.id))
    replies.push({
      receivedOn: r.receivedOn,
      way: r.way,
      text: (await opened(s, ABSENCE_REPLY_SEAL, r.textEnc, r.id)) ?? '',
      cited: r.id === found.resignationReplyId,
    });

  const lastDay = row.approvedLastDay ?? row.proposedLastDay;
  let unserved: ExitAbsence['unserved'] = null;
  if (row.noticeUnserved) {
    const { policy } = readSettlementPolicy(await rulesBook(s), lastDay);
    const recover =
      row.reason === 'abandonment' && found.terms.noticeRecovery !== 'as_resignation'
        ? found.terms.noticeRecovery === 'recover'
        : policy.recoverNoticeShortfall;
    let amount: bigint | null = null;
    // A month's pay or so: shown only to whoever may reveal this person's salary.
    const reveals =
      can(s, 'sensitive.salary.reveal') &&
      (await s.allows(casesResource, 'sensitive.salary.reveal', scope));
    const wanted = recover && approves && undecided && !!row.legalEntityId;
    if (wanted && reveals && row.legalEntityId) {
      amount = await noticeAmount(s, {
        personId: row.personId,
        employmentId: row.employmentId,
        legalEntityId: row.legalEntityId,
        lastWorkingDay: lastDay,
        days: row.noticeRequiredDays,
      });
      // It is worked from their pay: that it was shown is on record.
      await s.audit({
        action: 'offboarding.exit.notice_amount_shown',
        entityType: 'offboarding.exit_case',
        entityId: row.id,
      });
    }
    unserved = {
      recover,
      days: row.noticeRequiredDays,
      amount: amount === null ? null : String(amount),
      amountHidden: wanted && !reveals,
      gratuityForfeited:
        row.reason === 'abandonment' && found.terms.gratuityOnAbandonment === 'forfeit',
    };
  }
  const approvedServed = resignation && !undecided ? row.noticeServedAtApproval : null;
  const attended =
    resignation && undecided
      ? await attendedNotice(s, {
          personId: row.personId,
          from: row.noticeStart,
          to: lastDay,
        })
      : null;
  return {
    caseId: found.id,
    lastAttendedOn: found.lastAttendedOn,
    lastDayReason: found.lastDayReason,
    replies,
    unserved,
    attended,
    approvedServed,
    enquiry: found.terms.enquiry === 'required' ? await enquiryOf(s, found) : null,
  };
}
