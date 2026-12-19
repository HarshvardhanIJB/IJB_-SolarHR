import { describe, expect, it } from 'vitest';
import { previousHolderOf } from './previous-holder';

describe('previousHolderOf', () => {
  it('says when a holder who left went', () => {
    expect(
      previousHolderOf([{ personId: 'p1', endDate: '2026-09-30', continuedByEmploymentId: null }]),
    ).toEqual({ personId: 'p1', leftOn: '2026-09-30' });
  });

  it('gives no leaving date to a holder who moved to another seat', () => {
    expect(
      previousHolderOf([{ personId: 'p1', endDate: '2026-09-30', continuedByEmploymentId: 'e2' }]),
    ).toEqual({ personId: 'p1', leftOn: null });
  });

  it('takes the last holder of the seat', () => {
    expect(
      previousHolderOf([
        { personId: 'p1', endDate: '2025-03-31', continuedByEmploymentId: null },
        { personId: 'p2', endDate: '2026-01-15', continuedByEmploymentId: 'e9' },
      ]),
    ).toEqual({ personId: 'p2', leftOn: null });
  });

  it('is nobody for a seat that was never held', () => {
    expect(previousHolderOf([])).toBeNull();
  });
});
