import { describe, expect, it } from 'vitest';
import { canOpenFeedback, canSeeOthers, type ViewerFacts } from './visibility';

const facts = (over: Partial<ViewerFacts> = {}): ViewerFacts => ({
  canReadAll: false,
  seats: new Set(),
  pending: new Set(),
  ...over,
});

describe('canSeeOthers', () => {
  it('hides everything from a panel member who has not submitted', () => {
    const viewer = facts({ seats: new Set(['i1']), pending: new Set(['i1']) });
    expect(canSeeOthers(viewer, 'i1')).toBe(false);
    expect(canSeeOthers(viewer, 'i2')).toBe(false);
  });
  it('shows a panel member the other scorecards of their own interview once they submitted', () => {
    const viewer = facts({ seats: new Set(['i1']) });
    expect(canSeeOthers(viewer, 'i1')).toBe(true);
    // Another panel's interview stays closed to them.
    expect(canSeeOthers(viewer, 'i2')).toBe(false);
  });
  it('keeps a reader with the read-all permission blind while they owe a scorecard', () => {
    const viewer = facts({ canReadAll: true, seats: new Set(['i1']), pending: new Set(['i1']) });
    expect(canSeeOthers(viewer, 'i2')).toBe(false);
  });
  it('shows HR every interview of the application', () => {
    const viewer = facts({ canReadAll: true });
    expect(canSeeOthers(viewer, 'i1')).toBe(true);
    expect(canSeeOthers(viewer, 'i9')).toBe(true);
  });
  it('shows someone with no seat and no read permission nothing', () => {
    expect(canSeeOthers(facts(), 'i1')).toBe(false);
    expect(canOpenFeedback(facts())).toBe(false);
  });
});
