import { describe, expect, it } from 'vitest';
import { validateTemplateDefinition } from '@solarhr/core/templates';
import { scanFigures, type FigureFacts } from './figures';
import { OFFER_BODY, OFFER_FIELDS } from './letter';
import { nextState, submitProblems, validUntilOf } from './state';
import {
  assembleBody,
  diffParagraphs,
  paragraphsOf,
  splitBody,
  type BaseBlock,
  type WordingBlock,
} from './wording';

const base = splitBody(OFFER_BODY);
const asInput = (blocks: readonly BaseBlock[]): WordingBlock[] =>
  blocks.map((b) => (b.kind === 'text' ? b : { kind: 'fixed', ref: b.ref }));
const built = (blocks: WordingBlock[]) => {
  const result = assembleBody(base, blocks);
  if ('problem' in result) throw new Error(result.problem);
  return result.html;
};

describe('the standard letter as blocks', () => {
  it('lets the paragraphs be edited and keeps the table, the signature and the annexure fixed', () => {
    const fixed = base.flatMap((b) => (b.kind === 'fixed' ? [b.part] : []));
    expect(fixed).toContain('table');
    expect(fixed).toContain('signature');
    expect(fixed.filter((p) => p === 'annexure').length).toBeGreaterThan(0);
    const text = base.flatMap((b) => (b.kind === 'text' ? [b.text] : []));
    expect(text[0]).toBe('Offer of employment: {{positionTitle}}');
    expect(text[1]).toBe('Dear {{candidateName}},');
    expect(text[2]).toContain('**{{positionTitle}}**');
    // Nothing of the annexure can be typed into.
    expect(text.join(' ')).not.toContain('Statutory deductions');
  });

  it('puts an untouched letter back with the same paragraphs, passing the template checks', () => {
    const html = built(asInput(base));
    expect(paragraphsOf(html)).toEqual(paragraphsOf(OFFER_BODY));
    expect(() =>
      validateTemplateDefinition({ bodyHtml: html, fields: OFFER_FIELDS, subject: null }),
    ).not.toThrow();
  });

  it('prints typed markup as text, never as markup', () => {
    const blocks = asInput(base);
    blocks.splice(2, 0, {
      kind: 'text',
      text: '<script>alert("x")</script> & <b onclick=1>\n**bold**',
    });
    const html = built(blocks);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b ');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<br><strong>bold</strong>');
    expect(paragraphsOf(html)[2]).toBe('<script>alert("x")</script> & <b onclick=1>\n**bold**');
  });

  it('refuses a missing, repeated or moved fixed part, an empty paragraph and one after the annexure', () => {
    const blocks = asInput(base);
    const fixedAt = blocks.findIndex((b) => b.kind === 'fixed');
    expect(
      assembleBody(
        base,
        blocks.filter((_, i) => i !== fixedAt),
      ),
    ).toEqual({
      problem: 'fixed_parts',
    });
    expect(assembleBody(base, [...blocks, blocks[fixedAt]!])).toEqual({ problem: 'fixed_parts' });
    expect(assembleBody(base, [...blocks].reverse())).toEqual({ problem: 'fixed_parts' });
    expect(assembleBody(base, [{ kind: 'text', text: '  ' }, ...blocks])).toEqual({
      problem: 'empty',
    });
    expect(assembleBody(base, [...blocks, { kind: 'text', text: 'After it all.' }])).toEqual({
      problem: 'fixed_parts',
    });
  });

  it('leaves the required fields to the template checks: a paragraph holding one cannot just go', () => {
    const without = asInput(base).filter((b) => !(b.kind === 'text' && b.text.startsWith('Dear ')));
    expect(() =>
      validateTemplateDefinition({ bodyHtml: built(without), fields: OFFER_FIELDS, subject: null }),
    ).toThrow(/unusedField.*candidateName/);
  });

  it('says what was added, removed and reworded', () => {
    expect(diffParagraphs(['a', 'b', 'c'], ['a', 'B', 'c', 'd'])).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'changed', before: 'b', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
    expect(diffParagraphs(['a', 'b'], ['b'])).toEqual([
      { kind: 'removed', text: 'a' },
      { kind: 'same', text: 'b' },
    ]);
  });
});

describe('figures typed into the letter', () => {
  // ₹7,00,000 a year: ₹58,333.33 a month.
  const facts: FigureFacts = {
    monthlyPaise: [5_833_333n, 5_200_000n],
    annualPaise: [70_000_000n, 62_400_000n],
    joiningDate: '2027-01-15',
    validUntil: '2027-01-01',
    probationMonths: 6,
    noticeDays: 60,
  };
  const read = (text: string) =>
    scanFigures([text], facts).map((f) => [f.kind, f.verdict, f.about] as const);

  it.each([
    'Your annual salary will be ₹9,00,000.',
    'Your CTC is Rs. 9 lakh.',
    'You will be paid a salary of nine lakh rupees.',
    'The package is 9 LPA.',
    'Your pay of INR 900000 per annum starts at once.',
    'Your monthly salary is ₹70,000 p.m.',
    'Your CTC will be one crore.',
  ])('refuses a pay figure that disagrees: %s', (text) => {
    expect(read(text)).toContainEqual(['money', 'refused', 'pay']);
  });

  it.each([
    'Your annual salary is ₹7,00,000.',
    'Your CTC is 7 lakh per annum.',
    'Your salary comes to Rs 58,333 per month.',
    'Your salary comes to seven lakh.',
  ])('flags, and lets through, a pay figure that agrees: %s', (text) => {
    expect(read(text)).toEqual([['money', 'flagged', 'pay']]);
  });

  it.each([
    'Your CTC of ₹18,00,000 per annum includes gratuity and insurance.',
    'Your CTC including all allowances is ₹18,00,000.',
    'Your annual salary:\n₹18,00,000',
  ])('is not put off by another word or a line break: %s', (text) => {
    expect(read(text)).toContainEqual(['money', 'refused', 'pay']);
  });

  it('refuses the right amount under the wrong period', () => {
    expect(read('Your salary is ₹7,00,000 per month.')).toEqual([['money', 'refused', 'pay']]);
  });

  it.each([
    'We will pay a one-time joining bonus of ₹50,000.',
    'A retention bonus of Rs. 1 lakh per annum applies.',
    'Relocation is reimbursed up to 25,000 rupees.',
  ])('flags another payment: %s', (text) => {
    expect(read(text).map((r) => r[1])).toEqual(['flagged']);
  });

  it('reads dates against the joining and validity dates', () => {
    expect(read('Please join on 1 February 2027.')).toEqual([['date', 'refused', 'joining']]);
    expect(read('Please join on 15th January 2027.')).toEqual([['date', 'flagged', 'joining']]);
    expect(read('This offer is valid until 10/01/2027.')).toEqual([
      ['date', 'refused', 'validity'],
    ]);
    expect(read('Please accept by January 1 and join on 2027-01-15.')).toEqual([
      ['date', 'flagged', 'joining'],
      ['date', 'flagged', 'validity'],
    ]);
    expect(read('Our annual meet is on 3 March 2027.')).toEqual([['date', 'flagged', null]]);
  });

  it('reads notice and probation lengths, and only flags the clauses that speak of both', () => {
    expect(read('Your notice period is 30 days.')).toEqual([['duration', 'refused', 'notice']]);
    expect(read('Either side gives two months’ notice.')).toEqual([
      ['duration', 'flagged', 'notice'],
    ]);
    expect(read('You are on probation for three months.')).toEqual([
      ['duration', 'refused', 'probation'],
    ]);
    expect(read('Probation is 6 months.')).toEqual([['duration', 'flagged', 'probation']]);
    expect(read('Probation may be extended by 3 months.')).toEqual([['duration', 'flagged', null]]);
    expect(read('The notice during probation is 15 days.')).toEqual([
      ['duration', 'flagged', null],
    ]);
    expect(read('A service bond of two years applies.')).toEqual([['duration', 'flagged', null]]);
  });

  it('flags percentages, and finds nothing in merge fields or ordinary words', () => {
    expect(read('A variable of up to 10% may apply.')).toEqual([['percent', 'flagged', null]]);
    expect(read('Your salary is {{annualPay}}, joining {{joiningDate}}.')).toEqual([]);
    expect(read('You will work at one of our sites in Grade L6, reporting to the lead.')).toEqual(
      [],
    );
  });
});

describe('validity and the states added', () => {
  const base = {
    wageOk: true,
    hasStructure: true,
    hasLocation: true,
    flags: { bandException: false, budgetException: false },
    reason: null,
    joiningDate: '2027-03-01',
    today: '2027-01-01',
  };

  it('holds an offer to the company maximum, when there is one', () => {
    const long = { ...base, validUntil: '2027-01-12' };
    expect(submitProblems({ ...long, maxValidityDays: 10 })).toEqual(['validity_too_long']);
    expect(submitProblems({ ...long, maxValidityDays: 11 })).toEqual([]);
    expect(submitProblems({ ...long, maxValidityDays: null })).toEqual([]);
    expect(submitProblems({ ...base, validUntil: '2027-01-05', refusedFigures: 1 })).toEqual([
      'wording_figures',
    ]);
  });

  it('takes the extended date once there is one', () => {
    expect(validUntilOf({ validUntil: '2027-01-05', extendedUntil: null })).toBe('2027-01-05');
    expect(validUntilOf({ validUntil: '2027-01-05', extendedUntil: '2027-01-09' })).toBe(
      '2027-01-09',
    );
  });

  it('closes an accepted offer as did not join, and can only put it back', () => {
    expect(nextState('accepted', 'mark_did_not_join')).toBe('did_not_join');
    expect(nextState('did_not_join', 'undo_did_not_join')).toBe('accepted');
    expect(nextState('did_not_join', 'withdraw')).toBeNull();
    expect(nextState('sent', 'mark_did_not_join')).toBeNull();
  });
});
