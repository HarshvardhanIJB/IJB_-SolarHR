import { describe, expect, it } from 'vitest';
import { missingAnswers, pickTemplate, questionProblems, scaleProblems } from './ratings';
import { DEFAULT_QUESTIONS, DEFAULT_RATING_SCALE } from './template';

describe('ratings and templates', () => {
  it('accepts the starter scale and questions', () => {
    expect(scaleProblems(DEFAULT_RATING_SCALE)).toEqual([]);
    expect(questionProblems(DEFAULT_QUESTIONS)).toEqual([]);
  });

  it('refuses a short, unordered or unnamed scale', () => {
    expect(scaleProblems([{ value: 1, label: 'Only', description: '' }])).toContain(
      'scaleTooShort',
    );
    expect(
      scaleProblems([
        { value: 2, label: 'Two', description: '' },
        { value: 2, label: 'Again', description: '' },
      ]),
    ).toContain('scaleAscending');
    expect(
      scaleProblems([
        { value: 1, label: ' ', description: '' },
        { value: 2, label: 'Two', description: '' },
      ]),
    ).toContain('scaleLabel');
  });

  it('needs a manager rating question and repeated keys are refused', () => {
    const noRating = DEFAULT_QUESTIONS.filter((q) => q.kind !== 'rating');
    expect(questionProblems(noRating)).toContain('noManagerRating');
    expect(questionProblems([...DEFAULT_QUESTIONS, DEFAULT_QUESTIONS[0]!])).toContain(
      'questionKeyTwice',
    );
  });

  it('picks the template naming the grade, else the default', () => {
    const t = [
      { id: 'a', gradeIds: [] as string[] },
      { id: 'b', gradeIds: ['g1'] },
    ];
    expect(pickTemplate(t, 'g1')?.id).toBe('b');
    expect(pickTemplate(t, 'g2')?.id).toBe('a');
    expect(pickTemplate(t, null)?.id).toBe('a');
    expect(pickTemplate([{ id: 'b', gradeIds: ['g1'] }], 'g2')).toBeNull();
  });

  it('lists the required answers still empty', () => {
    expect(missingAnswers(DEFAULT_QUESTIONS, 'manager', { manager_summary: ' ' }, null)).toEqual([
      'manager_summary',
      'manager_rating',
    ]);
    expect(
      missingAnswers(DEFAULT_QUESTIONS, 'manager', { manager_summary: 'Good year' }, 3),
    ).toEqual([]);
  });
});
