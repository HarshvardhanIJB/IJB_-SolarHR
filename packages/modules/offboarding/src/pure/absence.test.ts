import { describe, expect, it } from 'vitest';
import {
  countsAsNotice,
  currentSpell,
  noticeHeading,
  noticeProgress,
  parseNoticePlan,
  replyDueOn,
  type SpellDay,
} from './absence';
import { letterBlock, lettersOffered } from './letters';
import { noticeSummary } from './notice';
import { HR_REASONS, SENSITIVE_REASONS } from './stages';

const table = (entries: [string, string, string][]) => ({
  kind: 'lookup' as const,
  dimensions: ['notice', 'attribute'],
  result: 'text' as const,
  rows: entries.flatMap(([key, template, days]) => [
    { keys: [key, 'template'], value: template },
    { keys: [key, 'reply_days'], value: days },
  ]),
});

const plan = parseNoticePlan(
  table([
    ['1', 'first', '7'],
    ['2', 'reminder', '7'],
    ['3', 'final', '10'],
  ]),
);

describe('the notices of an absence case', () => {
  it('reads the plan in order and requires the last, and only it, to be final', () => {
    expect(plan.map((x) => [x.step, x.template, x.replyDays])).toEqual([
      [1, 'first', 7],
      [2, 'reminder', 7],
      [3, 'final', 10],
    ]);
    expect(() => parseNoticePlan(table([['1', 'first', '7']]))).toThrow();
    expect(() =>
      parseNoticePlan(
        table([
          ['1', 'final', '7'],
          ['2', 'final', '7'],
        ]),
      ),
    ).toThrow();
    expect(() => parseNoticePlan(table([['2', 'final', '7']]))).toThrow();
    expect(() => parseNoticePlan(table([['1', 'final', '0']]))).toThrow();
  });

  it('counts only registered post and delivery by hand, never a queued e-mail', () => {
    expect(countsAsNotice('registered_post')).toBe(true);
    expect(countsAsNotice('by_hand')).toBe(true);
    expect(countsAsNotice('email')).toBe(false);
  });

  it('allows the next notice only after the time to reply, and the decision after the last', () => {
    expect(noticeProgress(plan, [], '2027-03-01')).toMatchObject({
      canPrepare: true,
      complete: false,
      served: 0,
    });
    // Prepared, not yet served (an e-mail alone leaves it here): nothing further may be prepared.
    const prepared = [{ step: 1, replyDueOn: null }];
    expect(noticeProgress(plan, prepared, '2027-06-01')).toMatchObject({
      canPrepare: false,
      served: 0,
    });
    const first = [{ step: 1, replyDueOn: replyDueOn('2027-03-01', 7) }];
    expect(noticeProgress(plan, first, '2027-03-08')).toMatchObject({
      canPrepare: false,
      waitUntil: '2027-03-08',
    });
    expect(noticeProgress(plan, first, '2027-03-09')).toMatchObject({
      canPrepare: true,
      next: { step: 2 },
    });
    const all = [
      ...first,
      { step: 2, replyDueOn: '2027-03-17' },
      { step: 3, replyDueOn: '2027-03-28' },
    ];
    expect(noticeProgress(plan, all, '2027-03-28')).toMatchObject({ complete: false });
    expect(noticeProgress(plan, all, '2027-03-29')).toMatchObject({ complete: true, next: null });
  });
});

describe('the run of absences a person is in now', () => {
  const days = (marks: string): SpellDay[] =>
    [...marks].map((m, i) => ({
      date: `2027-03-${String(i + 1).padStart(2, '0')}`,
      mark: m === 'a' ? 'absent' : m === 'o' ? 'off' : m === 'u' ? 'unknown' : 'other',
      attended: m === 'p',
    }));

  it('counts working days, skips days off and dates the last day attended', () => {
    expect(currentSpell(days('ppaaoaa'))).toEqual({
      absentFrom: '2027-03-03',
      lastAttendedOn: '2027-03-02',
      workingDays: 4,
      asOf: '2027-03-07',
      unknownOn: null,
    });
  });

  it('is read as of the last record, and stops at a day nothing is known of', () => {
    // Nothing on record yet for the latest days: still absent, as of the last one there is.
    expect(currentSpell(days('paaau'))).toMatchObject({ workingDays: 3, asOf: '2027-03-04' });
    expect(currentSpell(days('paaauo'))).toMatchObject({ workingDays: 3, asOf: '2027-03-04' });
    expect(currentSpell(days('pauaa'))).toMatchObject({
      absentFrom: '2027-03-04',
      workingDays: 2,
      unknownOn: '2027-03-03',
    });
    expect(currentSpell(days('aapuu'))).toBeNull();
  });

  it('is over once the person is back or asks for leave, and dates back past leave', () => {
    expect(currentSpell(days('paap'))).toBeNull();
    expect(currentSpell(days('paal'))).toBeNull();
    expect(currentSpell(days('plaa'))).toMatchObject({
      absentFrom: '2027-03-03',
      lastAttendedOn: '2027-03-01',
    });
    expect(currentSpell(days('aaaa'))).toMatchObject({ lastAttendedOn: null });
  });
});

describe('the heading of the last notice', () => {
  it('says "final" only where the policy sends more than one', () => {
    expect(noticeHeading(1)).toBe('Notice');
    expect(noticeHeading(3)).toBe('Final notice');
  });
});

describe('the exit of a person who stopped coming', () => {
  it('serves no day of notice', () => {
    expect(
      noticeSummary({
        reason: 'abandonment',
        noticeStart: '2027-03-02',
        requiredDays: 30,
        lastDay: '2027-03-02',
        release: 'none',
        unserved: true,
      }),
    ).toMatchObject({ servedDays: 0, shortfallDays: 30 });
  });

  it('is not one of the kinds HR raises by hand, and is hidden until approved', () => {
    expect(HR_REASONS).not.toContain('abandonment');
    expect(SENSITIVE_REASONS).toContain('abandonment');
  });

  it('ends with a letter that does not wait for clearance', () => {
    expect(lettersOffered('abandonment')).toEqual(['termination', 'experience']);
    const state = {
      reason: 'abandonment',
      stage: 'approved',
      today: '2027-04-01',
      lastDay: '2027-03-02',
      employmentEnded: true,
      clearanceComplete: false,
      overridden: false,
    };
    expect(letterBlock({ ...state, kind: 'termination' })).toBeNull();
    expect(letterBlock({ ...state, kind: 'experience' })).toBe('clearancePending');
  });
});
