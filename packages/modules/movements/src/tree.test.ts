import { describe, expect, it } from 'vitest';
import { wouldLoop } from './tree';

// boss ← old (the person) ← a, b ; "new" is a vacant seat under boss.
const current = new Map<string, string | null>([
  ['boss', null],
  ['old', 'boss'],
  ['a', 'old'],
  ['b', 'old'],
  ['new', 'boss'],
]);
const team = ['a', 'b'];

describe('the planned reporting tree', () => {
  it('refuses "follow" when the person is to report to one of their own team', () => {
    expect(
      wouldLoop({
        current,
        target: { positionId: 'new', reportsToPositionId: 'a' },
        team,
        teamToPositionId: 'new',
      }),
    ).toBe(true);
  });

  it('allows the team to follow when the person reports elsewhere', () => {
    expect(
      wouldLoop({
        current,
        target: { positionId: 'new', reportsToPositionId: 'boss' },
        team,
        teamToPositionId: 'new',
      }),
    ).toBe(false);
  });

  it('allows reporting to a team member who stays under the old seat', () => {
    expect(
      wouldLoop({
        current,
        target: { positionId: 'new', reportsToPositionId: 'a' },
        team,
        teamToPositionId: null,
      }),
    ).toBe(false);
  });

  it('allows one of the team to take the others over', () => {
    expect(
      wouldLoop({
        current,
        target: { positionId: 'new', reportsToPositionId: 'boss' },
        team,
        teamToPositionId: 'a',
      }),
    ).toBe(false);
  });
});
