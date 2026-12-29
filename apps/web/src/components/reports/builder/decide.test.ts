import { describe, expect, it } from 'vitest';
import { builderMode, wholeRing } from './decide';

describe('what the builder is for', () => {
  it('never rebuilds someone else’s report that cannot run for the viewer', () => {
    expect(builderMode({ mine: false, blocked: true }, false)).toBe('blocked');
    expect(builderMode({ mine: false, blocked: true }, true)).toBe('blocked');
    expect(builderMode({ mine: false, blocked: false }, false)).toBe('copy');
  });

  it('copies one’s own blocked report and changes the rest', () => {
    expect(builderMode({ mine: true, blocked: true }, false)).toBe('copy');
    expect(builderMode({ mine: true, blocked: false }, true)).toBe('copy');
    expect(builderMode({ mine: true, blocked: false }, false)).toBe('edit');
    expect(builderMode(undefined, false)).toBe('new');
  });
});

describe('a ring', () => {
  const whole = { more: 0, withheld: 0, empty: 0, truncated: false, notes: [] };

  it('is drawn only when every part of the whole is in it', () => {
    expect(wholeRing(whole)).toBe(true);
    for (const missing of [
      { more: 1 },
      { withheld: 1 },
      { empty: 1 },
      { truncated: true },
      { notes: ['Not listed: 1 pay run whose amounts you may not see.'] },
    ])
      expect(wholeRing({ ...whole, ...missing }), JSON.stringify(missing)).toBe(false);
  });
});
