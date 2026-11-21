import { describe, expect, it } from 'vitest';
import { allowedActions, nextStatus } from './state';

describe('interview status', () => {
  it('lets a scheduled interview be rescheduled, cancelled, completed or marked no-show', () => {
    expect(allowedActions('scheduled').sort()).toEqual([
      'cancel',
      'complete',
      'no_show',
      'reschedule',
    ]);
  });
  it('lets a no-show be rescheduled and nothing else', () => {
    expect(allowedActions('no_show')).toEqual(['reschedule']);
    expect(nextStatus('no_show', 'reschedule')).toBe('scheduled');
  });
  it('closes cancelled and completed interviews', () => {
    expect(allowedActions('cancelled')).toEqual([]);
    expect(allowedActions('completed')).toEqual([]);
    expect(nextStatus('cancelled', 'reschedule')).toBeNull();
  });
});
