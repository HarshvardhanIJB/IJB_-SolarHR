import { describe, expect, it } from 'vitest';
import { findSensitiveValue } from '../notifications/guard';
import { generateSigningReference } from './service';

describe('signing references', () => {
  it('never look sensitive to the notification guard, are well-formed and do not repeat', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20_000; i++) {
      const reference = generateSigningReference();
      expect(reference).toMatch(
        /^ESG-[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/,
      );
      expect(findSensitiveValue(reference)).toBeNull();
      // Also inside the notification text that carries it.
      expect(
        findSensitiveValue(`"Offer" has been signed by everyone (reference ${reference}).`),
      ).toBeNull();
      seen.add(reference);
    }
    expect(seen.size).toBe(20_000);
  });
});
