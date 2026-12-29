import { describe, expect, it } from 'vitest';
import { extraWorkState } from './extra-work-state';

describe('where a request for extra work stands', () => {
  it('never says approved of one the work cannot rest on', () => {
    expect(extraWorkState({ status: 'approved', waitingFor: null, counts: false })).toBe(
      'approvedNotCounting',
    );
    expect(extraWorkState({ status: 'approved', waitingFor: null, counts: true })).toBe('status');
  });

  it('says it waits for HR once the manager has passed it', () => {
    expect(extraWorkState({ status: 'pending', waitingFor: 'hr', counts: false })).toBe(
      'waitingHr',
    );
    expect(extraWorkState({ status: 'pending', waitingFor: 'manager', counts: false })).toBe(
      'status',
    );
  });
});

it('says a proposal nobody answered lapsed, not that it was withdrawn', () => {
  const row = { status: 'withdrawn', waitingFor: null, counts: false, askedBy: 'manager' };
  expect(extraWorkState({ ...row, consentAt: null })).toBe('lapsed');
  expect(extraWorkState({ ...row, consentAt: '2026-10-01T00:00:00Z' })).toBe('status');
});
