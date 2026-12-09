import { describe, expect, it } from 'vitest';
import { seatHeldFrom } from './seat';

describe('whether a seat is held for a move into it', () => {
  // Someone moved out on 1 June: the old seat's closed stay ends on 31 May.
  const vacated = [{ endDate: '2026-05-31' }];

  it('is free from the day the last holder left it', () => {
    expect(seatHeldFrom(vacated, '2026-06-01')).toBe(false);
    expect(seatHeldFrom(vacated, '2026-09-01')).toBe(false);
    expect(seatHeldFrom([], '2026-06-01')).toBe(false);
  });

  it('is held on any day that holder still sat in it', () => {
    expect(seatHeldFrom(vacated, '2026-05-31')).toBe(true);
    expect(seatHeldFrom(vacated, '2026-05-20')).toBe(true);
  });

  it('is held by an open stay, one starting later included', () => {
    expect(seatHeldFrom([{ endDate: null }], '2026-06-01')).toBe(true);
    expect(seatHeldFrom([...vacated, { endDate: null }], '2026-06-01')).toBe(true);
  });
});
