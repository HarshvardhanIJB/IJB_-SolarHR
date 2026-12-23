import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  appealOpen,
  daysBetween,
  filingWindow,
  nextStages,
  stageClock,
  yearlySummary,
  type StageLimits,
} from './index';

// Invented limits for the tests; the real ones come from the rule packs.
const limits: StageLimits = {
  posh: {
    complaintMonths: 3,
    extensionMonths: 3,
    inquiryDays: 90,
    reportDays: 10,
    actionDays: 60,
    appealDays: 90,
  },
  grievance: {
    ackDays: 3,
    startDays: 5,
    reviewDays: 15,
    hearingDays: 10,
    closeDays: 7,
    appealDays: 15,
  },
};

describe('dates', () => {
  it('adds days and months on the calendar', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(daysBetween('2026-01-01', '2026-03-01')).toBe(59);
  });
});

describe('stage clocks', () => {
  it('shows an inquiry as running, then late, from the limit in the pack', () => {
    const ok = stageClock('posh', 'inquiry', '2026-01-01', '2026-04-01', limits);
    expect(ok.dueOn).toBe('2026-04-01');
    expect(ok.late).toBe(false);
    const late = stageClock('posh', 'inquiry', '2026-01-01', '2026-04-05', limits);
    expect(late.late).toBe(true);
    expect(late.daysLate).toBe(4);
  });
  it('reads each stage from its own limit and gives none to the stages without one', () => {
    expect(stageClock('posh', 'report', '2026-01-01', '2026-01-11', limits).dueOn).toBe(
      '2026-01-11',
    );
    expect(stageClock('posh', 'action', '2026-01-01', '2026-01-01', limits).limitDays).toBe(60);
    expect(stageClock('posh', 'received', '2026-01-01', '2027-01-01', limits).late).toBe(false);
    expect(stageClock('grievance', 'filed', '2026-01-01', '2026-01-05', limits).late).toBe(true);
    expect(stageClock('grievance', 'closed', '2026-01-01', '2027-01-01', limits).late).toBe(false);
  });
  it('moves forward only along the stages of its kind', () => {
    expect(nextStages('posh', 'acknowledged')).toEqual(['conciliation', 'inquiry']);
    expect(nextStages('posh', 'received')).toEqual(['acknowledged']);
    expect(nextStages('grievance', 'under_review')).toEqual(['hearing', 'decided']);
    expect(nextStages('grievance', 'withdrawn')).toEqual([]);
    expect(nextStages('posh', 'closed')).toEqual(['appeal']);
    expect(nextStages('posh', 'appeal')).toEqual(['closed']);
  });
});

describe('filing window', () => {
  it('is within, extended or outside, and never a refusal', () => {
    expect(filingWindow('2026-01-15', '2026-04-15', limits.posh)).toBe('within');
    expect(filingWindow('2026-01-15', '2026-04-16', limits.posh)).toBe('extended');
    expect(filingWindow('2026-01-15', '2026-07-15', limits.posh)).toBe('extended');
    expect(filingWindow('2026-01-15', '2026-07-16', limits.posh)).toBe('outside');
  });
});

describe('appeal', () => {
  it('opens for the days the pack gives, once', () => {
    const base = { closedOn: '2026-01-01', appealDays: 90, appealUsed: false };
    expect(appealOpen({ ...base, today: '2026-04-01' })).toBe(true);
    expect(appealOpen({ ...base, today: '2026-04-02' })).toBe(false);
    expect(appealOpen({ ...base, today: '2026-01-02', appealUsed: true })).toBe(false);
    expect(appealOpen({ ...base, closedOn: null, today: '2026-01-02' })).toBe(false);
  });
});

describe('yearly summary', () => {
  it('counts only', () => {
    const summary = yearlySummary(
      [
        { raisedOn: '2026-02-01', stage: 'closed', kind: 'posh' },
        { raisedOn: '2026-03-01', stage: 'inquiry', kind: 'posh' },
        { raisedOn: '2026-11-20', stage: 'received', kind: 'posh' },
        { raisedOn: '2025-12-01', stage: 'report', kind: 'posh' },
      ],
      { from: '2026-01-01', to: '2026-12-31', today: '2026-12-01', inquiryDays: 90 },
    );
    expect(summary).toEqual({ received: 3, closed: 1, openBeyondInquiryLimit: 2 });
  });
});
