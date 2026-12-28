import { describe, expect, it } from 'vitest';
import { teamPan } from './testing';

describe("the invented PANs of the test teams' stories", () => {
  it('are of the right shape and differ between prefixes that start with the same letter', () => {
    const pans = ['WPR', 'WLN', 'WRL', 'WCP', 'XPEE', 'XABC', 'YTRAV', 'YABCD'].flatMap((prefix) =>
      [1, 2, 3, 4, 5, 6, 7].map((n) => teamPan(prefix, n)),
    );
    for (const pan of pans) expect(pan).toMatch(/^ZZ[A-Z]P[A-Z]\d{4}[A-Z]$/);
    expect(new Set(pans).size).toBe(pans.length);
  });
});
