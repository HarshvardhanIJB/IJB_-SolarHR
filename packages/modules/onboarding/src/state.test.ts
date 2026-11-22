import { describe, expect, it } from 'vitest';
import {
  ITEM_STATES,
  addDays,
  candidateIsDone,
  caseDueDate,
  caseStateFrom,
  daysToJoining,
  isOverdue,
  nextItemState,
  reminderLeadReached,
  remindersDue,
  toFollowDueDate,
  hasWorkFor,
  waitingOn,
  type ItemState,
} from './state';

const item = (status: ItemState, mandatory = true) => ({ status, mandatory });

describe('item states', () => {
  it('saves into in_progress from every status but accepted', () => {
    for (const from of ITEM_STATES) {
      expect(nextItemState(from, 'save')).toBe(from === 'accepted' ? null : 'in_progress');
    }
  });

  it('submits only from in_progress or to_follow, and waits for a decision when HR decides', () => {
    expect(nextItemState('in_progress', 'submit')).toBe('submitted');
    expect(nextItemState('to_follow', 'submit')).toBe('submitted');
    for (const from of ['not_started', 'submitted', 'accepted', 'rejected'] as const) {
      expect(nextItemState(from, 'submit')).toBeNull();
    }
  });

  it('accepts a recorded item at once when HR does not decide it', () => {
    expect(nextItemState('in_progress', 'submit', { needsReview: false })).toBe('accepted');
  });

  it('accepts or rejects only what was submitted', () => {
    for (const from of ITEM_STATES) {
      expect(nextItemState(from, 'accept')).toBe(from === 'submitted' ? 'accepted' : null);
      expect(nextItemState(from, 'reject')).toBe(from === 'submitted' ? 'rejected' : null);
    }
  });

  it('sends a finished item back with reopen, never an untouched or already returned one', () => {
    expect(nextItemState('accepted', 'reopen')).toBe('rejected');
    expect(nextItemState('submitted', 'reopen')).toBe('rejected');
    expect(nextItemState('to_follow', 'reopen')).toBe('rejected');
    expect(nextItemState('in_progress', 'reopen')).toBe('rejected');
    expect(nextItemState('not_started', 'reopen')).toBeNull();
    expect(nextItemState('rejected', 'reopen')).toBeNull();
  });

  it('allows "to follow" only where the checklist item permits it', () => {
    expect(nextItemState('not_started', 'to_follow')).toBeNull();
    expect(
      nextItemState('not_started', 'to_follow', { needsReview: true, toFollowAllowed: true }),
    ).toBe('to_follow');
    expect(
      nextItemState('submitted', 'to_follow', { needsReview: true, toFollowAllowed: true }),
    ).toBeNull();
  });

  it('a rejected item is fixed by saving and submitting again, not by submitting as it is', () => {
    expect(nextItemState('rejected', 'submit')).toBeNull();
    const saved = nextItemState('rejected', 'save')!;
    expect(nextItemState(saved, 'submit')).toBe('submitted');
  });
});

describe('case state', () => {
  it('is open while the candidate has something to do', () => {
    expect(caseStateFrom('open', [item('accepted'), item('in_progress')])).toBe('open');
    expect(caseStateFrom('open', [item('submitted'), item('rejected')])).toBe('open');
    expect(caseStateFrom('open', [item('not_started')])).toBe('open');
  });

  it('is in review once everything is sent and something waits for HR', () => {
    expect(caseStateFrom('open', [item('submitted'), item('accepted')])).toBe('in_review');
    expect(caseStateFrom('open', [item('submitted'), item('to_follow')])).toBe('in_review');
  });

  it('is verified when every applicable item is accepted or promised', () => {
    expect(caseStateFrom('in_review', [item('accepted'), item('accepted')])).toBe('verified');
    expect(caseStateFrom('in_review', [item('accepted'), item('to_follow')])).toBe('verified');
  });

  it('ignores optional items nobody started, but not optional items that were', () => {
    expect(caseStateFrom('open', [item('accepted'), item('not_started', false)])).toBe('verified');
    expect(caseStateFrom('open', [item('accepted'), item('in_progress', false)])).toBe('open');
    expect(caseStateFrom('open', [item('accepted'), item('submitted', false)])).toBe('in_review');
  });

  it('a case with no items is not verified, and a cancelled case stays cancelled', () => {
    expect(caseStateFrom('open', [])).toBe('open');
    expect(caseStateFrom('cancelled', [item('accepted')])).toBe('cancelled');
  });

  it('a verified case goes back to open when an item is sent back', () => {
    expect(caseStateFrom('verified', [item('accepted'), item('rejected')])).toBe('open');
  });

  it('says who is waited for', () => {
    expect(waitingOn('open', [item('in_progress')])).toBe('candidate');
    expect(waitingOn('in_review', [item('submitted'), item('accepted')])).toBe('hr');
    expect(waitingOn('verified', [item('accepted')])).toBe('nobody');
    expect(candidateIsDone([item('submitted'), item('not_started', false)])).toBe(true);
  });

  it('both sides can have work at once: sent documents are HR work while the candidate has more to do', () => {
    const mixed = [item('submitted'), item('in_progress')];
    expect(waitingOn('open', mixed)).toBe('candidate'); // the column keeps one name
    expect(hasWorkFor('candidate', 'open', mixed)).toBe(true);
    expect(hasWorkFor('hr', 'open', mixed)).toBe(true);
    // nothing sent yet: only the candidate
    expect(hasWorkFor('hr', 'open', [item('in_progress'), item('not_started')])).toBe(false);
    // everything sent: only HR
    const sent = [item('submitted'), item('accepted')];
    expect(hasWorkFor('hr', 'in_review', sent)).toBe(true);
    expect(hasWorkFor('candidate', 'in_review', sent)).toBe(false);
    // a sent-back item is the candidate's; an optional untouched item is nobody's
    expect(hasWorkFor('candidate', 'open', [item('accepted'), item('rejected')])).toBe(true);
    expect(hasWorkFor('hr', 'open', [item('accepted'), item('rejected')])).toBe(false);
    expect(
      hasWorkFor('candidate', 'in_review', [item('submitted'), item('not_started', false)]),
    ).toBe(false);
    // a case with no items is waiting on HR (nothing for the candidate to do)
    expect(hasWorkFor('hr', 'open', [])).toBe(true);
    // verified and cancelled cases need nobody
    expect(hasWorkFor('hr', 'verified', [item('accepted')])).toBe(false);
    expect(hasWorkFor('candidate', 'cancelled', [item('in_progress')])).toBe(false);
  });
});

describe('dates', () => {
  it('works in whole days with no clock', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(toFollowDueDate('2026-12-01', 30)).toBe('2026-12-31');
    expect(caseDueDate('2026-12-10', 3)).toBe('2026-12-07');
    expect(daysToJoining('2026-12-01', '2026-12-10')).toBe(9);
    expect(daysToJoining('2026-12-12', '2026-12-10')).toBe(-2);
    expect(isOverdue('2026-12-01', '2026-12-02')).toBe(true);
    expect(isOverdue('2026-12-02', '2026-12-02')).toBe(false);
    expect(isOverdue(null, '2026-12-02')).toBe(false);
  });

  it('chooses the tightest reminder lead already reached', () => {
    const leads = [7, 3, 1];
    expect(reminderLeadReached('2026-12-20', '2026-12-01', leads)).toBeNull();
    expect(reminderLeadReached('2026-12-20', '2026-12-13', leads)).toBe(7);
    expect(reminderLeadReached('2026-12-20', '2026-12-17', leads)).toBe(3);
    // A missed run sends the closest lead, not every lead in between.
    expect(reminderLeadReached('2026-12-20', '2026-12-19', leads)).toBe(1);
    // Overdue is still the tightest lead.
    expect(reminderLeadReached('2026-12-20', '2026-12-25', leads)).toBe(1);
  });

  it('lists reminders only for promised documents that have a due date', () => {
    const due = remindersDue(
      [
        { itemId: 'a', status: 'to_follow', toFollowDue: '2026-12-20' },
        { itemId: 'b', status: 'accepted', toFollowDue: '2026-12-20' },
        { itemId: 'c', status: 'to_follow', toFollowDue: null },
        { itemId: 'd', status: 'to_follow', toFollowDue: '2027-03-01' },
      ],
      '2026-12-19',
      [7, 3, 1],
    );
    expect(due).toEqual([{ itemId: 'a', leadDays: 1, dueDate: '2026-12-20' }]);
  });
});
