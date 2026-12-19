import { describe, expect, it } from 'vitest';
import { addDays, currentStage, isGoalLocked, remindersDue, type CycleDates } from './stages';

const dates: CycleDates = {
  goalLockDate: '2026-06-30',
  selfDueOn: '2027-04-10',
  peerDueOn: '2027-04-17',
  managerDueOn: '2027-04-24',
  calibrationDueOn: '2027-05-01',
  plannedReleaseOn: '2027-05-08',
  reminderDays: 3,
};

describe('stages', () => {
  it('follows the dates', () => {
    expect(currentStage(dates, '2027-01-01')).toBe('self');
    expect(currentStage(dates, '2027-04-10')).toBe('self');
    expect(currentStage(dates, '2027-04-11')).toBe('peer');
    expect(currentStage(dates, '2027-04-24')).toBe('manager');
    expect(currentStage(dates, '2027-04-25')).toBe('calibration');
    expect(currentStage(dates, '2027-05-02')).toBe('release');
  });

  it('locks goals from the lock date', () => {
    expect(isGoalLocked('2026-06-30', '2026-06-29')).toBe(false);
    expect(isGoalLocked('2026-06-30', '2026-06-30')).toBe(true);
    expect(isGoalLocked(null, '2030-01-01')).toBe(false);
  });

  it('adds days across a month end', () => {
    expect(addDays('2027-01-30', 3)).toBe('2027-02-02');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  it('reminds before, on and after a due date, once per key', () => {
    expect(remindersDue(dates, '2027-04-07').map((r) => r.key)).toEqual(['self:2027-04-07']);
    expect(remindersDue(dates, '2027-04-10').map((r) => r.key)).toEqual(['self:2027-04-10']);
    const after = remindersDue(dates, '2027-04-11');
    expect(after.map((r) => [r.stage, r.overdue])).toEqual([['self', true]]);
    expect(remindersDue(dates, '2027-02-01')).toEqual([]);
  });
});
