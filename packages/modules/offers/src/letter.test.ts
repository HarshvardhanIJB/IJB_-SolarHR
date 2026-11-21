import { describe, expect, it } from 'vitest';
import { checkMergeData, parseFields, validateTemplateDefinition } from '@solarhr/core/templates';
import {
  APPOINTMENT_BODY,
  APPOINTMENT_FIELDS,
  OFFER_BODY,
  OFFER_FIELDS,
  appointmentMergeData,
  buildAnnexure,
  offerMergeData,
  type LetterFacts,
} from './letter';
import type { StoredBreakdown } from './compute';

const breakdown: StoredBreakdown = {
  date: '2030-06-03',
  regime: 'new_code',
  lines: [
    {
      code: 'earning.basic',
      label: 'Basic',
      section: 'earnings',
      effect: 'earning',
      amount: '4000000',
    },
    {
      code: 'earning.hra',
      label: 'House rent allowance',
      section: 'earnings',
      effect: 'earning',
      amount: '1600000',
    },
    {
      code: 'earning.zero',
      label: 'Nothing here',
      section: 'earnings',
      effect: 'earning',
      amount: '0',
    },
    {
      code: 'deduction.pf',
      label: 'Provident fund',
      section: 'statutory',
      effect: 'deduction',
      amount: '480000',
    },
    {
      code: 'employer.pf',
      label: 'Employer provident fund',
      section: 'statutory',
      effect: 'employer',
      amount: '480000',
    },
  ],
  totals: {
    gross: '5600000',
    deductions: '480000',
    net: '5120000',
    employer: '480000',
    cost: '6080000',
  },
  issues: [],
};
const facts: LetterFacts = {
  candidateName: 'Meera Demo-Applicant',
  positionTitle: 'Quality Engineer',
  department: 'Quality',
  gradeLabel: 'Level 6',
  location: 'Ahmedabad Plant, Ahmedabad',
  joiningDate: '2030-06-03',
  validUntil: '2030-05-20',
  probationMonths: 6,
  noticeDays: null,
  annualPayPaise: 67_200_000n,
  breakdown,
};

describe('the letter templates', () => {
  it('use only declared fields and declare only fields they use', () => {
    expect(() =>
      validateTemplateDefinition({
        subject: 'Offer of employment: {{positionTitle}}',
        bodyHtml: OFFER_BODY,
        fields: parseFields(OFFER_FIELDS),
      }),
    ).not.toThrow();
    expect(() =>
      validateTemplateDefinition({
        subject: 'Appointment: {{positionTitle}}',
        bodyHtml: APPOINTMENT_BODY,
        fields: parseFields(APPOINTMENT_FIELDS),
      }),
    ).not.toThrow();
  });

  it('are given merge data that checks against the declared fields', () => {
    expect(() => checkMergeData(parseFields(OFFER_FIELDS), offerMergeData(facts))).not.toThrow();
    expect(() =>
      checkMergeData(parseFields(APPOINTMENT_FIELDS), appointmentMergeData(facts, {})),
    ).not.toThrow();
    expect(() =>
      checkMergeData(
        parseFields(APPOINTMENT_FIELDS),
        appointmentMergeData(facts, { employeeCode: 'DEMO0001', reportingTo: 'A Demo-Manager' }),
      ),
    ).not.toThrow();
  });

  it('say "as per company policy" where the grade policy gives no term', () => {
    const data = offerMergeData(facts);
    expect(data.probationTerm).toBe('6 months');
    expect(data.noticeTerm).toBe('As per company policy');
  });
});

describe('the annexure', () => {
  it('lists the components with monthly and annual columns that line up row by row', () => {
    const a = buildAnnexure(breakdown);
    const labels = a.labels.split('\n');
    const monthly = a.monthly.split('\n');
    const annual = a.annual.split('\n');
    expect(monthly).toHaveLength(labels.length);
    expect(annual).toHaveLength(labels.length);
    const row = (label: string) => labels.findIndex((l) => l.trim() === label);
    expect(monthly[row('Basic')]).toBe('40,000');
    expect(annual[row('Basic')]).toBe('4,80,000');
    expect(monthly[row('Net monthly pay (in hand)')]).toBe('51,200');
    expect(annual[row('Cost to company')]).toBe('7,29,600');
    // A component of nothing is left out.
    expect(labels.some((l) => l.includes('Nothing here'))).toBe(false);
    // The section headings carry no amount.
    expect(monthly[row('Earnings')]).toBe('');
  });
});
