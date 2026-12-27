import { describe, expect, it } from 'vitest';
import { validateTemplateDefinition } from '@solarhr/core/templates';
import { scanFigures, type FigureFacts } from './figures';
import { OFFER_BODY, OFFER_FIELDS } from './letter';
import { nextState, submitProblems, validUntilOf } from './state';
import {
  assembleBody,
  diffLetter,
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

  it('shows a paragraph moved past a fixed part as a move', () => {
    const blocks = asInput(base);
    const table = blocks.findIndex((b) => b.kind === 'fixed');
    const moved = [...blocks];
    [moved[table], moved[table + 1]] = [moved[table + 1]!, moved[table]!];
    expect(diffLetter(base, splitBody(built(moved))).filter((c) => c.kind !== 'same')).toEqual([
      {
        kind: 'moved',
        text: expect.stringContaining('breakdown of your pay') as string,
        from: 'table',
        to: 'top',
      },
    ]);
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
    scanFigures([text], facts).map((f) => [f.kind, f.text, f.proposal?.term ?? null, f.differs]);

  // Sentences a refusing scan got wrong one way or the other: each is shown, none is stopped.
  it.each([
    [
      'The joining bonus is recoverable if you resign before 31 March 2028.',
      [['date', '31 March 2028', 'joining', true]],
    ],
    ['Return the NDA by 5 March 2027.', [['date', '5 March 2027', 'joining', true]]],
    ['Give 7 days’ notice before any leave.', [['duration', '7 days’', 'notice', true]]],
    ['Your package is 1.8 Cr per annum.', [['money', '1.8 Cr', 'annualPay', true]]],
    ['You will be on 18L.', [['money', '18L', 'annualPay', true]]],
    ['CTC (excluding bonus) is Rs 18,00,000.', [['money', 'Rs 18,00,000', 'annualPay', true]]],
    ['You will earn Rs 18,00,000 a year.', [['money', 'Rs 18,00,000', 'annualPay', true]]],
  ])('highlights the figure in: %s', (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it('keeps two paragraphs typed alike as two places in the letter', () => {
    const same = 'A bonus of ₹50,000 applies.';
    expect(scanFigures([same, 'Nothing typed.', same], facts).map((f) => f.paragraphNo)).toEqual([
      0, 2,
    ]);
  });

  it('sets an amount beside the yearly or the monthly pay, and says when it agrees', () => {
    expect(read('Your annual salary is ₹7,00,000.')).toEqual([
      ['money', '₹7,00,000', 'annualPay', false],
    ]);
    expect(read('Your salary comes to Rs 58,333 per month.')).toEqual([
      ['money', 'Rs 58,333', 'monthlyPay', false],
    ]);
    expect(read('Your salary is ₹7,00,000 per month.')).toEqual([
      ['money', '₹7,00,000', 'monthlyPay', true],
    ]);
    expect(read('You will be paid seven lakh.')).toEqual([
      ['money', 'seven lakh', 'annualPay', false],
    ]);
  });

  it('reads dates, lengths, percentages and any other number, in digits or in words', () => {
    expect(read('Please accept by 1 January and join on 2027-01-15.')).toEqual([
      ['date', '1 January', 'joining', true],
      ['date', '2027-01-15', 'joining', false],
    ]);
    expect(read('Probation is six months.')).toEqual([
      ['duration', 'six months', 'probation', false],
    ]);
    expect(read('A bond of two years applies, with up to 10% variable.')).toEqual([
      ['duration', 'two years', null, false],
      ['percent', '10%', null, false],
    ]);
    expect(read('Report to desk 4 with three photographs.')).toEqual([
      ['number', '4', null, false],
      ['number', 'three', null, false],
    ]);
  });

  it('marks where each stands, and finds nothing in merge fields or plain words', () => {
    const [figure] = scanFigures(['A bonus of **₹50,000** for {{candidateName}}.'], facts);
    expect(figure!.paragraph.slice(figure!.start, figure!.end)).toBe('₹50,000');
    expect(read('Your salary is {{annualPay}}, joining {{joiningDate}}.')).toEqual([]);
    expect(read('You will report to the site lead.')).toEqual([]);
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
