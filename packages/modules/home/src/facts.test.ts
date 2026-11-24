import { describe, expect, it } from 'vitest';
import { FACT_TYPES, requestFacts } from './facts';
import { dateIn, daysBetween } from './context';
import { INLINE_DECISION_TYPES } from './pure';

describe('dates in the organisation’s zone', () => {
  it('puts an instant just after local midnight on the local day, not the UTC day', () => {
    const instant = new Date('2026-11-05T19:00:00Z'); // 00:30 on 6 November in India
    expect(instant.toISOString().slice(0, 10)).toBe('2026-11-05');
    expect(dateIn('Asia/Kolkata', instant)).toBe('2026-11-06');
    expect(dateIn('Asia/Kolkata', new Date('2026-11-06T18:29:59Z'))).toBe('2026-11-06');
    expect(dateIn('Asia/Kolkata', new Date('2026-11-06T18:30:00Z'))).toBe('2026-11-07');
    expect(dateIn('UTC', instant)).toBe('2026-11-05');
  });

  it('counts whole days between organisation dates', () => {
    expect(daysBetween('2026-11-02', '2026-11-06')).toBe(4);
    expect(daysBetween('2026-11-06', '2026-11-06')).toBe(0);
  });
});

describe('facts', () => {
  it('are given for exactly the kinds decided in the inbox', () => {
    expect([...FACT_TYPES].sort()).toEqual([...INLINE_DECISION_TYPES].sort());
  });

  it('say there is nothing to read for a kind decided on its own screen (no read is made)', async () => {
    const session = {} as never;
    for (const entityType of [
      'payroll.run_approval',
      'offers.offer_version',
      'people.bank_change',
    ]) {
      expect(
        await requestFacts(
          session,
          { entityType, entityId: 'x' },
          { today: '2026-11-06', timeZone: 'Asia/Kolkata' },
        ),
      ).toEqual({ state: 'none' });
    }
  });
});
