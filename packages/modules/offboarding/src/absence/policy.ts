import { ConflictError, type ScopedSession } from '@solarhr/core';
import type { AbsenceTerms } from '@solarhr/db';
import type { LookupValue, PackDefinition, RuleVersion } from '@solarhr/rules';
import { ABSENCE_POLICY_PACK, COUNTRY } from '../constants';
import { policyBook } from '../policy';
import { parseNoticePlan, type NoticeStep } from '../pure/absence';

/*
 * The company's policy on absence without notice as its own rule pack (a stored pack cannot gain a
 * field, so this is not part of the offboarding or settlement packs): how long an absence must last
 * before a case, the notices to send with the days to reply to each, and whether an unserved notice
 * is recovered when services end for abandonment. A company enters its own values.
 */

export const absencePolicyPack: PackDefinition = {
  key: ABSENCE_POLICY_PACK,
  label: 'Absence without notice',
  description:
    'For a person who stops coming to work without resigning: the working days of unexplained absence before a case may be opened, the notices to send in order (per notice number: template first|reminder|final, reply_days), and the company’s answers to the legal questions of ending service for abandonment. Confirm each answer with your lawyer; the usual starting point is in the field’s label.',
  regimeAware: false,
  fields: [
    {
      name: 'open_after_absent_days',
      kind: 'count',
      label: 'Working days absent without leave before a case may be opened',
    },
    {
      name: 'notices',
      kind: 'lookup',
      dimensions: ['notice', 'attribute'],
      result: 'text',
      label: 'Notices in order (per notice: template first|reminder|final, reply_days)',
    },
    {
      name: 'recover_notice_on_abandonment',
      kind: 'text',
      options: ['as_resignation', 'recover', 'waive'],
      label:
        'Unserved notice when services end for abandonment (start with as_resignation; confirm with your lawyer)',
    },
    {
      name: 'gratuity_on_abandonment',
      kind: 'text',
      options: ['pay', 'forfeit'],
      label:
        'Gratuity when services end for abandonment (start with pay; confirm with your lawyer)',
    },
    {
      name: 'settlement_deadline_as',
      kind: 'text',
      options: ['employer_ended', 'resignation'],
      label:
        'Final-settlement deadline abandonment falls under (start with employer_ended; confirm with your lawyer)',
    },
    {
      name: 'settlement_deadline_from',
      kind: 'text',
      options: ['approval', 'last_working_day'],
      label: 'Day that deadline is counted from (start with approval; confirm with your lawyer)',
    },
    {
      name: 'enquiry_before_abandonment',
      kind: 'text',
      options: ['required', 'not_required'],
      label:
        'Domestic enquiry before services end for abandonment (required where your written policy holds one)',
    },
    {
      name: 'reply_clock_from',
      kind: 'text',
      options: ['posting', 'delivery'],
      label:
        'Time to reply to a posted notice runs from (start with posting; confirm with your lawyer)',
    },
  ],
};

export interface AbsencePolicy {
  versionId: string;
  openAfterDays: number;
  plan: NoticeStep[];
  terms: AbsenceTerms;
}

/** The policy in force on `date`; a missing or malformed version is a refusal, never a default. */
export async function absencePolicyOn(s: ScopedSession, date: string): Promise<AbsencePolicy> {
  const book = await policyBook(s);
  try {
    const r = book.resolve(ABSENCE_POLICY_PACK, { date, scope: { country: COUNTRY } });
    const days = r.count('open_after_absent_days');
    const openAfterDays = Number(days.n / days.d);
    if (openAfterDays < 1) throw new Error('no threshold');
    const one = <T extends string>(field: string, options: readonly T[]): T => {
      const value = r.text(field) as T;
      if (!options.includes(value)) throw new Error(field);
      return value;
    };
    return {
      versionId: r.versionId,
      openAfterDays,
      plan: parseNoticePlan(r.lookup('notices') as LookupValue),
      terms: {
        noticeRecovery: one('recover_notice_on_abandonment', [
          'as_resignation',
          'recover',
          'waive',
        ]),
        gratuityOnAbandonment: one('gratuity_on_abandonment', ['pay', 'forfeit']),
        deadlineAs: one('settlement_deadline_as', ['employer_ended', 'resignation']),
        deadlineFrom: one('settlement_deadline_from', ['approval', 'last_working_day']),
        replyClockFrom: one('reply_clock_from', ['posting', 'delivery']),
        enquiry: one('enquiry_before_abandonment', ['required', 'not_required']),
      },
    };
  } catch {
    throw new ConflictError('errors.offboarding.noAbsencePolicy');
  }
}

/** INVENTED demo values for the demo organisation, marked unverified. */
export function demoAbsencePolicy(effectiveFrom: string): RuleVersion {
  const notice = (key: string, template: string, days: string) => [
    { keys: [key, 'template'], value: template },
    { keys: [key, 'reply_days'], value: days },
  ];
  return {
    id: `${ABSENCE_POLICY_PACK}:demo:1`,
    packKey: ABSENCE_POLICY_PACK,
    effectiveFrom,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: 'demo',
    changeNote: 'Invented demo values.',
    values: {
      open_after_absent_days: { kind: 'count', value: '5' },
      notices: {
        kind: 'lookup',
        dimensions: ['notice', 'attribute'],
        result: 'text',
        rows: [
          ...notice('1', 'first', '7'),
          ...notice('2', 'reminder', '7'),
          ...notice('3', 'final', '10'),
        ],
      },
      recover_notice_on_abandonment: { kind: 'text', value: 'as_resignation' },
      gratuity_on_abandonment: { kind: 'text', value: 'pay' },
      settlement_deadline_as: { kind: 'text', value: 'employer_ended' },
      settlement_deadline_from: { kind: 'text', value: 'approval' },
      reply_clock_from: { kind: 'text', value: 'posting' },
      enquiry_before_abandonment: { kind: 'text', value: 'required' },
    },
  } as RuleVersion;
}
