import { ConflictError, type ScopedSession } from '@solarhr/core';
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
    'For a person who stops coming to work without resigning: the working days of unexplained absence before a case may be opened, the notices to send in order (per notice number: template first|reminder|final, reply_days), and how an unserved notice is treated when services end for abandonment.',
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
      label: 'Unserved notice when services end for abandonment',
    },
  ],
};

export interface AbsencePolicy {
  versionId: string;
  openAfterDays: number;
  plan: NoticeStep[];
}

/** The policy in force on `date`; a missing or malformed version is a refusal, never a default. */
export async function absencePolicyOn(s: ScopedSession, date: string): Promise<AbsencePolicy> {
  const book = await policyBook(s);
  try {
    const r = book.resolve(ABSENCE_POLICY_PACK, { date, scope: { country: COUNTRY } });
    const days = r.count('open_after_absent_days');
    const openAfterDays = Number(days.n / days.d);
    if (openAfterDays < 1) throw new Error('no threshold');
    return {
      versionId: r.versionId,
      openAfterDays,
      plan: parseNoticePlan(r.lookup('notices') as LookupValue),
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
    },
  } as RuleVersion;
}
