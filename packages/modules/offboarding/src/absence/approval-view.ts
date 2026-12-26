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
import { can, casesResource, trustedSession, unsealJson } from '../context';
import { offboardingPermissions as p } from '../permissions';
import { repliesOf } from './shared';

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
    /** Paise as text; null when it cannot be worked out yet. */
    amount: string | null;
    gratuityForfeited: boolean;
  } | null;
  /** A resignation during the absence, not yet approved: notice served so far. */
  attended: { served: number; absent: number; toCome: number } | null;
  /** The count kept when it was approved, which the settlement uses. */
  approvedServed: number | null;
}

export async function exitAbsence(s: ScopedSession, row: ExitCaseRow): Promise<ExitAbsence | null> {
  const t = trustedSession(s);
  const undecided = row.stage === 'pending' || row.stage === 'sent_back';
  const resignation = !row.noticeUnserved && row.reason === 'resignation';
  let [found] = await t.tx
    .select()
    .from(absenceCases)
    .where(and(eq(absenceCases.orgId, s.actor.orgId), eq(absenceCases.exitCaseId, row.id)))
    .limit(1);
  // A resignation nobody has linked yet is counted by attendance all the same while a case is open:
  // its approver is shown that too.
  if (!found && resignation && undecided)
    [found] = await t.tx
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
      text: await unsealJson<string>(s, ABSENCE_REPLY_SEAL, r.textEnc),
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
    if (recover && approves && undecided && row.legalEntityId) {
      amount = await noticeAmount(s, {
        personId: row.personId,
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
  };
}
