import { ConflictError, getFieldCipher, ScopedSession, systemActor } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import type { LookupValue, PackDefinition, Rational, RuleBook, RuleVersion } from '@solarhr/rules';
import { ASSETS_ITEM, COUNTRY, POLICY_PACK } from './constants';
import { CLEARANCE_PERMISSIONS } from './permissions';
import {
  parseChecklist,
  parseQuestions,
  type ChecklistItem,
  type InterviewQuestion,
} from './pure/policy';

/*
 * The company's offboarding policy as one rule pack: the clearance checklist (which department
 * signs what, by which permission), the exit interview questions, the retirement age and day, how
 * far ahead a contract end or retirement is proposed, how long a former employee keeps access to
 * their own documents, and the signing window of letters. Nothing of it is a literal in code.
 */

const table = (name: string, first: string, label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: [first, 'attribute'],
  result: 'text' as const,
  label,
});

export const offboardingPolicyPack: PackDefinition = {
  key: POLICY_PACK,
  label: 'Offboarding: clearance, exit interview, retirement and access',
  description:
    'The clearance checklist (per item: department, label, sign_off permission, order; the item "assets" is the asset register’s clearance), the exit interview questions (per question: text, kind text|rating|yes_no, order), the retirement age and the day it takes effect, how many days ahead a contract end or retirement is proposed, how many days a former employee keeps access to their own documents, and the days an authorised signatory has to sign a letter.',
  regimeAware: false,
  fields: [
    table('clearance_items', 'item', 'Clearance checklist'),
    table('interview_questions', 'question', 'Exit interview questions'),
    { name: 'retirement_age', kind: 'count', label: 'Retirement age (years)' },
    {
      name: 'retirement_on',
      kind: 'text',
      options: ['birthday', 'month_end'],
      label: 'Retirement takes effect on the birthday or at the end of that month',
    },
    {
      name: 'proposal_lead_days',
      kind: 'count',
      label: 'Days ahead to propose a contract end or retirement',
    },
    {
      name: 'former_access_days',
      kind: 'count',
      label: 'Days a former employee keeps access to their documents',
    },
    { name: 'letter_signing_days', kind: 'count', label: 'Days a signatory has to sign a letter' },
  ],
};

export const DEMO_EFFECTIVE_FROM = '2024-04-01';

const rows = (entries: Record<string, Record<string, string>>) =>
  Object.entries(entries).flatMap(([key, attrs]) =>
    Object.entries(attrs).map(([attribute, value]) => ({ keys: [key, attribute], value })),
  );

/** INVENTED demo values for the demo organisation, marked unverified. */
export function demoOffboardingPolicy(): RuleVersion {
  return {
    id: `${POLICY_PACK}:demo:1`,
    packKey: POLICY_PACK,
    effectiveFrom: DEMO_EFFECTIVE_FROM,
    scope: { country: COUNTRY },
    status: 'approved',
    verified: false,
    source: 'demo',
    changeNote: 'Invented demo values.',
    values: {
      clearance_items: {
        kind: 'lookup',
        dimensions: ['item', 'attribute'],
        result: 'text',
        rows: rows({
          assets: { department: 'Assets', label: 'Company property returned', order: '1' },
          it: {
            department: 'IT',
            label: 'Email, systems and access closed',
            sign_off: 'offboarding.clearance.it',
            order: '2',
          },
          admin: {
            department: 'Administration',
            label: 'ID card, keys and parking returned',
            sign_off: 'offboarding.clearance.admin',
            order: '3',
          },
          finance: {
            department: 'Finance',
            label: 'Advances, loans and claims settled',
            sign_off: 'offboarding.clearance.finance',
            order: '4',
          },
          hr: {
            department: 'HR',
            label: 'Work handed over and records complete',
            sign_off: 'offboarding.clearance.hr',
            order: '5',
          },
        }),
      },
      interview_questions: {
        kind: 'lookup',
        dimensions: ['question', 'attribute'],
        result: 'text',
        rows: rows({
          reason: { text: 'What is the main reason you are leaving?', kind: 'text', order: '1' },
          manager: {
            text: 'How would you rate the support from your manager?',
            kind: 'rating',
            order: '2',
          },
          growth: {
            text: 'How would you rate your chances to learn and grow here?',
            kind: 'rating',
            order: '3',
          },
          again: { text: 'Would you consider working with us again?', kind: 'yes_no', order: '4' },
          change: { text: 'What one thing should we change?', kind: 'text', order: '5' },
        }),
      },
      retirement_age: { kind: 'count', value: '58' },
      retirement_on: { kind: 'text', value: 'month_end' },
      proposal_lead_days: { kind: 'count', value: '60' },
      former_access_days: { kind: 'count', value: '180' },
      letter_signing_days: { kind: 'count', value: '7' },
    },
  } as RuleVersion;
}

export function policyBook(s: ScopedSession): Promise<RuleBook> {
  return loadRuleBook(new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher()));
}

const whole = (r: Rational): number => Number(r.n / r.d);

export interface OffboardingPolicy {
  versionId: string;
  checklist: ChecklistItem[];
  questions: InterviewQuestion[];
  retirementAge: number;
  retirementOn: 'birthday' | 'month_end';
  proposalLeadDays: number;
  formerAccessDays: number;
  letterSigningDays: number;
}

/** The policy in force on `date`; a missing or malformed version is a refusal, never a default. */
export function readPolicy(book: RuleBook, date: string): OffboardingPolicy {
  try {
    const r = book.resolve(POLICY_PACK, { date, scope: { country: COUNTRY } });
    return {
      versionId: r.versionId,
      checklist: parseChecklist(
        r.lookup('clearance_items') as LookupValue,
        CLEARANCE_PERMISSIONS,
        ASSETS_ITEM,
      ),
      questions: parseQuestions(r.lookup('interview_questions') as LookupValue),
      retirementAge: whole(r.count('retirement_age')),
      retirementOn: r.text('retirement_on') === 'birthday' ? 'birthday' : 'month_end',
      proposalLeadDays: whole(r.count('proposal_lead_days')),
      formerAccessDays: whole(r.count('former_access_days')),
      letterSigningDays: whole(r.count('letter_signing_days')),
    };
  } catch {
    throw new ConflictError('errors.offboarding.noPolicy');
  }
}

export async function policyOn(s: ScopedSession, date: string): Promise<OffboardingPolicy> {
  return readPolicy(await policyBook(s), date);
}
