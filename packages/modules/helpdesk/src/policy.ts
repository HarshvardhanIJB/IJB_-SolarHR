import { ScopedSession, getFieldCipher, systemActor, ConflictError } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import type { Resolution } from '@solarhr/rules';
import { COUNTRY, HELPDESK_PACK, POSH_PACK } from './constants';
import type { StageLimits } from './pure';

/*
 * The limits in force on a date, read from the organisation's rule packs as the system (policy is
 * not personal data; the caller has already checked its own permission). No value is written in
 * code: a pack without a version in force is a set-up problem and says so.
 */

const num = (r: Resolution, field: string): number => {
  const v = r.count(field);
  return Number(v.n / v.d);
};

export async function readStageLimits(s: ScopedSession, date: string): Promise<StageLimits> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  const book = await loadRuleBook(system);
  try {
    const posh = book.resolve(POSH_PACK, { date, scope: { country: COUNTRY } });
    const policy = book.resolve(HELPDESK_PACK, { date, scope: { country: COUNTRY } });
    return {
      posh: {
        complaintMonths: num(posh, 'complaint_months'),
        extensionMonths: num(posh, 'extension_months'),
        inquiryDays: num(posh, 'inquiry_days'),
        reportDays: num(posh, 'report_days'),
        actionDays: num(posh, 'action_days'),
        appealDays: num(posh, 'appeal_days'),
      },
      grievance: {
        ackDays: num(policy, 'grievance_ack_days'),
        startDays: num(policy, 'grievance_start_days'),
        reviewDays: num(policy, 'grievance_review_days'),
        hearingDays: num(policy, 'grievance_hearing_days'),
        closeDays: num(policy, 'grievance_close_days'),
        appealDays: num(policy, 'grievance_appeal_days'),
      },
    };
  } catch {
    throw new ConflictError('errors.helpdesk.limitsMissing');
  }
}

/** Days a resolved help case may be reopened. */
export async function readReopenDays(s: ScopedSession, date: string): Promise<number> {
  const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
  const book = await loadRuleBook(system);
  try {
    return num(book.resolve(HELPDESK_PACK, { date, scope: { country: COUNTRY } }), 'reopen_days');
  } catch {
    throw new ConflictError('errors.helpdesk.limitsMissing');
  }
}
