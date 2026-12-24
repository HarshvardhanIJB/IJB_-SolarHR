import { describe, expect, it } from 'vitest';
import { PAYROLL_RUN_STATUS_VALUES } from '@solarhr/db';
import { LOCKED_RUN_STATUSES, NEITHER_RUN_STATUSES, OPEN_RUN_STATUSES } from './closed';

describe('payroll run statuses and closing an entity', () => {
  // A status the payroll module adds must be placed here by someone: it either blocks a close
  // (not finished), sets the earliest day a close may name (locked), or is said to be neither.
  it('every status of a payroll run is in exactly one of the three lists', () => {
    const lists = [OPEN_RUN_STATUSES, LOCKED_RUN_STATUSES, NEITHER_RUN_STATUSES] as const;
    const placed = lists.flatMap((list) => [...list]);
    expect(new Set(placed).size, 'a status is in two lists').toBe(placed.length);
    expect([...placed].sort()).toEqual([...PAYROLL_RUN_STATUS_VALUES].sort());
  });
});
