import { describe, expect, it } from 'vitest';
import {
  evaluateKnockout,
  knockoutRuleIssues,
  normaliseAnswer,
  validateAnswers,
  type QuestionDef,
} from './knockout';

const q = (over: Partial<QuestionDef> & Pick<QuestionDef, 'key' | 'kind'>): QuestionDef => ({
  text: `Question ${over.key}`,
  options: [],
  required: false,
  knockout: null,
  ...over,
});

const questions: QuestionDef[] = [
  q({ key: 'license', kind: 'yes_no', required: true, knockout: { accept: ['yes'] } }),
  q({
    key: 'travel',
    kind: 'choice',
    options: ['Never', 'Sometimes', 'Often'],
    knockout: { accept: ['Sometimes', 'Often'] },
  }),
  q({ key: 'salary', kind: 'number', knockout: { max: 1200000 } }),
  q({ key: 'years', kind: 'number', knockout: { min: 2 } }),
  q({ key: 'about', kind: 'text' }),
];

describe('validateAnswers', () => {
  it('requires required questions and keeps the stored form of each answer', () => {
    const { issues, clean } = validateAnswers(questions, {
      travel: 'Often',
      salary: '900000',
      about: ' hello ',
    });
    expect(issues).toEqual([{ key: 'license', code: 'required' }]);
    expect(clean).toEqual({ travel: 'Often', salary: 900000, about: 'hello' });
  });
  it('refuses an option that is not offered and a number that is not one', () => {
    const { issues } = validateAnswers(questions, {
      license: true,
      travel: 'Daily',
      salary: 'lots',
    });
    expect(issues).toEqual([
      { key: 'travel', code: 'option' },
      { key: 'salary', code: 'number' },
    ]);
  });
  it('turns yes and no into one form', () => {
    expect(normaliseAnswer(questions[0]!, true)).toBe('yes');
    expect(normaliseAnswer(questions[0]!, 'no')).toBe('no');
    expect(normaliseAnswer(questions[0]!, 'maybe')).toBeNull();
  });
});

describe('evaluateKnockout', () => {
  it('flags answers outside the accepted ones and outside the range, and names why', () => {
    const { clean } = validateAnswers(questions, {
      license: 'no',
      travel: 'Never',
      salary: 1500000,
      years: 1,
    });
    const result = evaluateKnockout(questions, clean);
    expect(result.knockedOut).toBe(true);
    expect(result.failures.map((f) => [f.questionKey, f.reason])).toEqual([
      ['license', 'answer'],
      ['travel', 'answer'],
      ['salary', 'above'],
      ['years', 'below'],
    ]);
    expect(result.failures[0]!.question).toBe('Question license');
  });
  it('flags nothing when every criterion is met', () => {
    const { clean } = validateAnswers(questions, {
      license: 'yes',
      travel: 'Sometimes',
      salary: 800000,
      years: 5,
    });
    expect(evaluateKnockout(questions, clean)).toEqual({ knockedOut: false, failures: [] });
  });
  it('does not flag an optional question left unanswered', () => {
    const { clean } = validateAnswers(questions, { license: 'yes' });
    expect(evaluateKnockout(questions, clean).knockedOut).toBe(false);
  });
});

describe('knockoutRuleIssues', () => {
  it('checks the rule against the question it belongs to', () => {
    expect(knockoutRuleIssues({ kind: 'text', options: [] }, { accept: ['x'] })).toEqual([
      'textCannotKnockOut',
    ]);
    expect(knockoutRuleIssues({ kind: 'number', options: [] }, {})).toEqual(['rangeMissing']);
    expect(knockoutRuleIssues({ kind: 'number', options: [] }, { min: 5, max: 2 })).toEqual([
      'rangeOrder',
    ]);
    expect(knockoutRuleIssues({ kind: 'choice', options: ['A', 'B'] }, { accept: ['C'] })).toEqual([
      'acceptUnknown',
    ]);
    expect(knockoutRuleIssues({ kind: 'yes_no', options: [] }, { accept: ['yes'] })).toEqual([]);
    expect(knockoutRuleIssues({ kind: 'yes_no', options: [] }, null)).toEqual([]);
  });
});
