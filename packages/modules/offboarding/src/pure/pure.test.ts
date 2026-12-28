import { describe, expect, it } from 'vitest';
import type { LookupValue } from '@solarhr/rules';
import {
  addDays,
  answersProblem,
  assetsCleared,
  birthdayAt,
  changeBlock,
  clearanceState,
  daysInclusive,
  letterBlock,
  lettersOffered,
  mergeAccessRecord,
  monthEnd,
  noticeDaysOf,
  noticeEnds,
  noticeSummary,
  parseChecklist,
  parseQuestions,
  releaseProblem,
  releasesFor,
  shownToPerson,
  employmentReopened,
  visibilityOf,
  waitingOnClearance,
} from './index';

const lookup = (rows: [string, string, string][]): LookupValue => ({
  kind: 'lookup',
  dimensions: ['item', 'attribute'],
  result: 'text',
  rows: rows.map(([a, b, value]) => ({ keys: [a, b], value })),
});

describe('dates', () => {
  it('counts calendar days in UTC', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysInclusive('2026-12-01', '2026-12-31')).toBe(31);
    expect(daysInclusive('2026-12-02', '2026-12-01')).toBe(0);
    expect(monthEnd('2028-02-10')).toBe('2028-02-29');
    expect(birthdayAt('1968-02-29', 58)).toBe('2026-02-28');
    expect(birthdayAt('1968-07-15', 58)).toBe('2026-07-15');
  });
});

describe('notice', () => {
  it('never offers to recover a shortfall from someone the company is letting go', () => {
    expect(releasesFor('resignation')).toEqual(['none', 'early_release', 'waiver']);
    expect(releasesFor('termination')).toEqual(['none', 'waiver', 'in_lieu']);
    expect(releasesFor('dismissal')).toEqual(['none', 'waiver']);
    expect(releasesFor('death')).toEqual(['none']);
    const base = { noticeStart: '2026-12-01', requiredDays: 60, lastDay: '2026-12-10' };
    const why = 'Said at the desk';
    expect(
      releaseProblem({
        ...base,
        reason: 'termination',
        release: 'early_release',
        releaseReason: why,
      }),
    ).toBe('releaseNotAllowed');
    expect(
      releaseProblem({ ...base, reason: 'dismissal', release: 'in_lieu', releaseReason: why }),
    ).toBe('releaseNotAllowed');
    // A waiver for a death is a wrong input, said as one.
    expect(
      releaseProblem({ ...base, reason: 'death', release: 'waiver', releaseReason: null }),
    ).toBe('releaseNotNeeded');
    // A resignation counted by attendance may be short though the calendar says it was served.
    const served = { ...base, lastDay: '2027-03-31', reason: 'resignation' };
    const waiver = { ...served, release: 'waiver' as const, releaseReason: why };
    expect(releaseProblem(waiver)).toBe('releaseNotNeeded');
    expect(releaseProblem({ ...waiver, counted: true })).toBeNull();
    expect(releaseProblem({ ...waiver, counted: true, releaseReason: null })).toBe(
      'releaseReasonNeeded',
    );
    // Pay in lieu: the days are told as they are.
    expect(
      noticeSummary({ ...base, reason: 'termination', release: 'in_lieu' }).forSettlement,
    ).toEqual({ noticeRequiredDays: 60, noticeServedDays: 10 });
  });
  it('reads the policy value, and never turns a missing or wrong one into zero', () => {
    expect(noticeDaysOf('60')).toBe(60);
    expect(noticeDaysOf('0')).toBe(0);
    for (const bad of [null, '', 'sixty', '-1', '30.5', '366', '3000'])
      expect(noticeDaysOf(bad)).toBeNull();
  });
  it('ends the notice the required days after it starts, the start counted', () => {
    expect(noticeEnds('2026-12-01', 60)).toBe('2027-01-29');
    expect(noticeEnds('2026-12-01', 0)).toBe('2026-12-01');
  });
  it('gives served days and the shortfall, and passes days to the settlement', () => {
    const base = { reason: 'resignation', noticeStart: '2026-12-01', requiredDays: 60 };
    expect(noticeSummary({ ...base, lastDay: '2027-01-29', release: 'none' })).toEqual({
      noticeEnds: '2027-01-29',
      servedDays: 60,
      shortfallDays: 0,
      forSettlement: { noticeRequiredDays: 60, noticeServedDays: 60 },
    });
    // Early release at the person's request: the shortfall stays, the policy decides what follows.
    expect(
      noticeSummary({ ...base, lastDay: '2026-12-30', release: 'early_release' }),
    ).toMatchObject({
      servedDays: 30,
      shortfallDays: 30,
      forSettlement: { noticeRequiredDays: 60, noticeServedDays: 30 },
    });
    // A waiver by the company: the settlement sees no shortfall.
    expect(noticeSummary({ ...base, lastDay: '2026-12-30', release: 'waiver' })).toMatchObject({
      shortfallDays: 30,
      forSettlement: { noticeRequiredDays: 30, noticeServedDays: 30 },
    });
    expect(
      noticeSummary({ ...base, reason: 'death', lastDay: '2026-12-05', release: 'none' })
        .forSettlement,
    ).toEqual({ noticeRequiredDays: 0, noticeServedDays: 0 });
  });
  it('asks for a release, with a reason, only when the last day is before the notice ends', () => {
    const base = {
      reason: 'resignation',
      noticeStart: '2026-12-01',
      requiredDays: 60,
      releaseReason: null,
    };
    expect(releaseProblem({ ...base, lastDay: '2026-11-30', release: 'none' })).toBe(
      'lastDayBeforeNotice',
    );
    expect(releaseProblem({ ...base, lastDay: '2026-12-30', release: 'none' })).toBe(
      'releaseNeeded',
    );
    expect(releaseProblem({ ...base, lastDay: '2026-12-30', release: 'waiver' })).toBe(
      'releaseReasonNeeded',
    );
    expect(
      releaseProblem({
        ...base,
        lastDay: '2026-12-30',
        release: 'waiver',
        releaseReason: 'Project closed',
      }),
    ).toBeNull();
    expect(releaseProblem({ ...base, lastDay: '2027-01-29', release: 'early_release' })).toBe(
      'releaseNotNeeded',
    );
    expect(releaseProblem({ ...base, lastDay: '2027-02-15', release: 'none' })).toBeNull();
    expect(
      releaseProblem({ ...base, reason: 'death', lastDay: '2026-11-01', release: 'none' }),
    ).toBeNull();
  });
});

describe('stages', () => {
  it('shows a resignation to its person at once, an exit HR raised only once approved', () => {
    expect(shownToPerson({ reason: 'resignation', stage: 'pending' })).toBe(true);
    expect(shownToPerson({ reason: 'termination', stage: 'pending' })).toBe(false);
    expect(shownToPerson({ reason: 'termination', stage: 'sent_back' })).toBe(false);
    expect(shownToPerson({ reason: 'termination', stage: 'rejected' })).toBe(false);
    expect(shownToPerson({ reason: 'termination', stage: 'approved' })).toBe(true);
    expect(shownToPerson({ reason: 'end_of_contract', stage: 'proposed' })).toBe(false);
    expect(shownToPerson({ reason: 'death', stage: 'approved' })).toBe(false);
    // A resignation HR recorded for them is shown once approved, like any exit HR raised.
    const recorded = { reason: 'resignation', origin: 'hr' };
    expect(shownToPerson({ ...recorded, stage: 'pending' })).toBe(false);
    expect(shownToPerson({ ...recorded, stage: 'approved' })).toBe(true);
  });
  it('allows a change only to an approved exit before its last day with a draft settlement', () => {
    const base = {
      stage: 'approved',
      today: '2026-12-10',
      lastDay: '2026-12-31',
      settlementStatus: 'draft',
      pendingChange: false,
    };
    expect(changeBlock(base)).toBeNull();
    expect(changeBlock({ ...base, settlementStatus: null })).toBeNull();
    expect(changeBlock({ ...base, stage: 'pending' })).toBe('notApproved');
    expect(changeBlock({ ...base, today: '2027-01-01' })).toBe('lastDayPassed');
    expect(changeBlock({ ...base, settlementStatus: 'verifying' })).toBe('settlementMoved');
    expect(changeBlock({ ...base, pendingChange: true })).toBe('changePending');
  });
  it('notices an employment open again after an approved exit, not an earlier end', () => {
    const base = { stage: 'left', lastDay: '2026-12-31' };
    expect(employmentReopened({ ...base, endDate: '2026-12-31' })).toBe(false);
    expect(employmentReopened({ ...base, endDate: null })).toBe(true);
    expect(employmentReopened({ ...base, endDate: '2027-01-31' })).toBe(true);
    expect(employmentReopened({ ...base, endDate: '2026-12-15' })).toBe(false);
    expect(employmentReopened({ ...base, stage: 'pending', endDate: null })).toBe(false);
  });
  it('shows the full exit only to case readers and the person', () => {
    const who = (canReadCase: boolean, isSelf: boolean, raisedBySelf = false) =>
      visibilityOf({ canReadCase, isSelf, raisedBySelf });
    expect(who(true, false)).toBe('full');
    expect(who(false, false)).toBe('date_only');
    // Their own resignation in full; an exit HR raised as a date, even to one who reads cases.
    expect(who(false, true, true)).toBe('full');
    expect(who(true, true, false)).toBe('date_only');
  });
});

describe('clearance', () => {
  it('clears the assets item only when nothing is held and no clearance waits', () => {
    expect(assetsCleared({ outstanding: 0, clearanceStatus: null })).toBe(true);
    expect(assetsCleared({ outstanding: 0, clearanceStatus: 'approved' })).toBe(true);
    expect(assetsCleared({ outstanding: 2, clearanceStatus: 'draft' })).toBe(false);
    expect(assetsCleared({ outstanding: 2, clearanceStatus: 'pending' })).toBe(false);
  });
  it('is complete when every item is cleared, and an override lets the settlement go on', () => {
    const none = { outstanding: 0, clearanceStatus: null } as const;
    const state = clearanceState([{ status: 'cleared' }, { status: 'pending' }], none);
    expect(state).toEqual({ complete: false, pending: 1, notCleared: 0 });
    expect(waitingOnClearance(state, false)).toBe(true);
    expect(waitingOnClearance(state, true)).toBe(false);
    expect(clearanceState([{ status: 'not_cleared' }], none)).toEqual({
      complete: false,
      pending: 0,
      notCleared: 1,
    });
    expect(
      clearanceState([{ status: 'cleared' }], { outstanding: 1, clearanceStatus: null }),
    ).toEqual({ complete: false, pending: 1, notCleared: 0 });
    expect(clearanceState([{ status: 'cleared' }], none).complete).toBe(true);
  });
});

describe('letters', () => {
  const base = {
    kind: 'relieving' as const,
    reason: 'resignation',
    stage: 'left',
    today: '2027-01-02',
    lastDay: '2026-12-31',
    employmentEnded: true,
    clearanceComplete: true,
    overridden: false,
  };
  it('are issued only after the last day, with the employment ended and clearance done', () => {
    expect(letterBlock(base)).toBeNull();
    expect(letterBlock({ ...base, today: '2026-12-31' })).toBe('beforeLastDay');
    expect(letterBlock({ ...base, employmentEnded: false })).toBe('employmentNotEnded');
    expect(letterBlock({ ...base, clearanceComplete: false })).toBe('clearancePending');
    expect(letterBlock({ ...base, clearanceComplete: false, overridden: true })).toBeNull();
    expect(letterBlock({ ...base, stage: 'pending' })).toBe('notApproved');
  });
  it('offer no relieving letter after a death', () => {
    expect(letterBlock({ ...base, reason: 'death' })).toBe('noRelievingOnDeath');
    expect(letterBlock({ ...base, reason: 'death', kind: 'experience' })).toBeNull();
    expect(lettersOffered('death')).toEqual(['experience']);
    expect(lettersOffered('termination')).toEqual(['relieving', 'experience']);
  });
});

describe('policy tables', () => {
  const allowed = ['offboarding.clearance.it', 'offboarding.clearance.hr'];
  it('reads the checklist in order, with the assets item naming no permission', () => {
    const items = parseChecklist(
      lookup([
        ['it', 'department', 'IT'],
        ['it', 'label', 'Email and systems closed'],
        ['it', 'sign_off', 'offboarding.clearance.it'],
        ['it', 'order', '2'],
        ['assets', 'department', 'Assets'],
        ['assets', 'label', 'Company property returned'],
        ['assets', 'order', '1'],
      ]),
      allowed,
      'assets',
    );
    expect(items.map((i) => [i.key, i.signOff])).toEqual([
      ['assets', null],
      ['it', 'offboarding.clearance.it'],
    ]);
  });
  it('refuses an item that names a permission outside the clearance set', () => {
    expect(() =>
      parseChecklist(
        lookup([
          ['x', 'department', 'X'],
          ['x', 'label', 'Anything'],
          ['x', 'sign_off', 'core.*'],
        ]),
        allowed,
        'assets',
      ),
    ).toThrow(/unknown permission/);
  });
  it('reads questions and checks answers by kind', () => {
    const questions = parseQuestions(
      lookup([
        ['why', 'text', 'Why are you leaving?'],
        ['why', 'order', '1'],
        ['score', 'text', 'How was working here?'],
        ['score', 'kind', 'rating'],
        ['score', 'order', '2'],
        ['again', 'text', 'Would you work here again?'],
        ['again', 'kind', 'yes_no'],
        ['again', 'order', '3'],
      ]),
    );
    expect(questions.map((q) => [q.key, q.kind])).toEqual([
      ['why', 'text'],
      ['score', 'rating'],
      ['again', 'yes_no'],
    ]);
    expect(answersProblem(questions, { why: 'Moving city', score: '4', again: 'yes' })).toBeNull();
    expect(answersProblem(questions, { why: 'Moving city', score: '7', again: 'yes' })).toBe(
      'badRating',
    );
    expect(answersProblem(questions, { why: 'Moving city', score: '4' })).toBe('answerAll');
    expect(answersProblem(questions, { why: 'x', score: '4', again: 'no', extra: 'y' })).toBe(
      'unknownQuestion',
    );
  });
});

describe('what an exit keeps about the login it changed', () => {
  const first = {
    ended: [{ id: 'a', effectiveTo: null, endedOn: '2027-01-31' }],
    removed: [],
    former: { id: 'f', effectiveTo: '2027-07-31' },
    disabled: false,
  };
  const nothing = { ended: [], removed: [], former: null, disabled: false };

  it('is never written over by a later step that found nothing left to change', () => {
    expect(mergeAccessRecord(first, nothing)).toEqual(first);
    expect(mergeAccessRecord(null, nothing)).toEqual(nothing);
  });

  it('adds what a later step did, keeping the first end a role had', () => {
    expect(
      mergeAccessRecord(first, {
        ...nothing,
        ended: [
          { id: 'a', effectiveTo: '2027-03-31', endedOn: '2027-02-28' },
          { id: 'b', effectiveTo: '2028-01-01', endedOn: '2027-02-28' },
        ],
        disabled: true,
      }),
    ).toEqual({
      ...first,
      ended: [
        { id: 'a', effectiveTo: null, endedOn: '2027-02-28' },
        { id: 'b', effectiveTo: '2028-01-01', endedOn: '2027-02-28' },
      ],
      disabled: true,
    });
  });
});
