import type { PackDefinition, RuleVersion } from '@solarhr/rules';
import { COUNTRY, HELPDESK_PACK, POSH_PACK } from './constants';

/*
 * The time limits of the committees as rule packs, so the company changes them as data. Every value
 * shipped here is a default and UNVERIFIED: the owner's lawyer confirms each one (the limits in the
 * law on the prevention of sexual harassment at work are read from the Act and its rules, which this
 * product does not interpret). A late stage is shown as late; no limit ever blocks a complaint.
 */

const count = (name: string, label: string) => ({ name, kind: 'count' as const, label });

export const poshTimeLimitsPack: PackDefinition = {
  key: POSH_PACK,
  label: 'Complaints of sexual harassment: time limits',
  description:
    'How long a complaint of sexual harassment may wait before the Internal Committee acts. Unverified defaults for the organisation’s lawyer to confirm. A late complaint is never refused: the committee is asked for the reason.',
  regimeAware: false,
  fields: [
    count('complaint_months', 'Complaint is made within this many months of the incident'),
    count(
      'extension_months',
      'The committee may extend that by this many months, with a recorded reason',
    ),
    count('inquiry_days', 'Inquiry is completed within this many days'),
    count('report_days', 'The report follows within this many days after the inquiry'),
    count('action_days', 'The employer acts on the report within this many days'),
    count('appeal_days', 'An appeal is made within this many days'),
  ],
};

export const helpdeskPolicyPack: PackDefinition = {
  key: HELPDESK_PACK,
  label: 'Help cases and grievances: time targets',
  description:
    'Days a grievance may spend in each stage before it is escalated to the committee’s presiding member, and how long a resolved help case may be reopened.',
  regimeAware: false,
  fields: [
    count('grievance_ack_days', 'A grievance is acknowledged within this many days'),
    count(
      'grievance_start_days',
      'Review of an acknowledged grievance starts within this many days',
    ),
    count(
      'grievance_review_days',
      'A grievance under review is heard or decided within this many days',
    ),
    count('grievance_hearing_days', 'A hearing ends in a decision within this many days'),
    count('grievance_close_days', 'A decided grievance is closed within this many days'),
    count('grievance_appeal_days', 'The one appeal is made within this many days of closing'),
    count('reopen_days', 'A resolved help case may be reopened within this many days'),
  ],
};

export const HELPDESK_PACKS: readonly PackDefinition[] = [poshTimeLimitsPack, helpdeskPolicyPack];

export const DEFAULTS_FROM = '2024-04-01';

const version = (
  packKey: string,
  values: Record<string, string>,
  changeNote: string,
): RuleVersion =>
  ({
    id: `${packKey}:default:1`,
    packKey,
    effectiveFrom: DEFAULTS_FROM,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: 'default',
    changeNote,
    values: Object.fromEntries(
      Object.entries(values).map(([name, value]) => [name, { kind: 'count', value }]),
    ),
  }) as RuleVersion;

export const POSH_DEFAULTS = version(
  POSH_PACK,
  {
    complaint_months: '3',
    extension_months: '3',
    inquiry_days: '90',
    report_days: '10',
    action_days: '60',
    appeal_days: '90',
  },
  'Unverified defaults: the lawyer confirms each limit.',
);

export const HELPDESK_DEFAULTS = version(
  HELPDESK_PACK,
  {
    grievance_ack_days: '3',
    grievance_start_days: '5',
    grievance_review_days: '15',
    grievance_hearing_days: '10',
    grievance_close_days: '7',
    grievance_appeal_days: '15',
    reopen_days: '7',
  },
  'Unverified defaults: HR confirms the targets.',
);
