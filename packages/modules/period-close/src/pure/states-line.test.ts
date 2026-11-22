import { describe, expect, it } from 'vitest';
import {
  HR_GROUP,
  buildLine,
  canMove,
  confirmerOfSeat,
  groupProgress,
  nextStatus,
  settleStatus,
  type LineSeat,
} from './index';

const seat = (
  positionId: string,
  reportsTo: string | null,
  holder: string | null,
  canSignIn = true,
): LineSeat => ({
  positionId,
  reportsToPositionId: reportsTo,
  holderPersonId: holder,
  holderCanSignIn: canSignIn,
});

describe('period states', () => {
  it('moves along the legal path only', () => {
    expect(nextStatus('open', 'start_verification')).toBe('verification');
    expect(nextStatus('verification', 'all_confirmed')).toBe('ready');
    expect(nextStatus('ready', 'confirmation_lost')).toBe('verification');
    expect(nextStatus('ready', 'close')).toBe('closed');
    expect(nextStatus('closed', 'reopen')).toBe('reopened');
    expect(nextStatus('reopened', 'close')).toBe('closed');
    expect(canMove('open', 'close')).toBe(false);
    expect(canMove('verification', 'close')).toBe(false);
    expect(canMove('closed', 'close')).toBe(false);
    expect(canMove('open', 'reopen')).toBe(false);
    expect(() => nextStatus('verification', 'close')).toThrow();
  });

  it('settles a verifying period from what is true now', () => {
    expect(settleStatus('verification', true)).toBe('ready');
    expect(settleStatus('ready', false)).toBe('verification');
    expect(settleStatus('reopened', false)).toBe('reopened');
    expect(settleStatus('reopened', true)).toBe('ready');
    expect(settleStatus('closed', false)).toBe('closed');
    expect(settleStatus('open', true)).toBe('open');
  });
});

// CEO (p0) <- Head (p1) <- Lead (p2) <- two employees (p3, p4)
const chain = [
  seat('s0', null, 'p0'),
  seat('s1', 's0', 'p1'),
  seat('s2', 's1', 'p2'),
  seat('s3', 's2', 'p3'),
  seat('s4', 's2', 'p4'),
];
const people = ['p0', 'p1', 'p2', 'p3', 'p4'].map((personId, i) => ({
  personId,
  positionId: `s${i}`,
}));

describe('the verification line', () => {
  it('groups people under the manager above, in a tree that ends at HR', () => {
    const line = buildLine(chain, people);
    expect(line.groupOf).toEqual({ p0: HR_GROUP, p1: 'p0', p2: 'p1', p3: 'p2', p4: 'p2' });
    const byKey = Object.fromEntries(line.groups.map((g) => [g.key, g]));
    expect(byKey[HR_GROUP]!.members).toEqual(['p0']);
    expect(byKey.p2!.members).toEqual(['p3', 'p4']);
    expect(byKey.p2!.parentKey).toBe('p1');
    expect(byKey.p1!.parentKey).toBe('p0');
    expect(byKey.p0!.parentKey).toBe(HR_GROUP);
    expect(byKey[HR_GROUP]!.parentKey).toBeNull();
    expect(byKey.p1!.childKeys).toEqual(['p2']);
    expect(line.groups[0]!.key).toBe(HR_GROUP);
  });

  it('passes a vacant manager seat to the next filled seat above', () => {
    const seats = [
      seat('s0', null, 'p0'),
      seat('s1', 's0', null), // vacant head
      seat('s2', 's1', 'p2'),
      seat('s3', 's2', 'p3'),
    ];
    expect(confirmerOfSeat(new Map(seats.map((s) => [s.positionId, s])), 's2')).toBe('p0');
    const line = buildLine(seats, [
      { personId: 'p2', positionId: 's2' },
      { personId: 'p3', positionId: 's3' },
    ]);
    expect(line.groupOf).toEqual({ p2: 'p0', p3: 'p2' });
  });

  it('passes over a filled seat whose holder cannot sign in', () => {
    const seats = [seat('s0', null, 'p0'), seat('s1', 's0', 'p1', false), seat('s2', 's1', 'p2')];
    const line = buildLine(seats, [{ personId: 'p2', positionId: 's2' }]);
    expect(line.groupOf).toEqual({ p2: 'p0' });
  });

  it('sends the top of the line and people without a seat to HR', () => {
    const line = buildLine(chain, [
      { personId: 'p0', positionId: 's0' },
      { personId: 'px', positionId: null },
    ]);
    expect(line.groupOf).toEqual({ p0: HR_GROUP, px: HR_GROUP });
  });

  it('never makes someone their own confirmer and survives a reporting loop', () => {
    const loop = [seat('a', 'b', 'pa'), seat('b', 'a', 'pb')];
    const line = buildLine(loop, [
      { personId: 'pa', positionId: 'a' },
      { personId: 'pb', positionId: 'b' },
    ]);
    expect(line.groupOf).toEqual({ pa: 'pb', pb: 'pa' });
    // Every group still reaches HR: no group is its own ancestor.
    for (const g of line.groups) {
      let cursor: string | null = g.key;
      for (let i = 0; i < 10 && cursor && cursor !== HR_GROUP; i += 1) {
        cursor = line.groups.find((x) => x.key === cursor)?.parentKey ?? null;
      }
      expect(cursor).toBe(HR_GROUP);
    }
  });

  it('includes an upper manager with no direct reports among the people', () => {
    const line = buildLine(chain, [{ personId: 'p3', positionId: 's3' }]);
    expect(line.groups.map((g) => g.key)).toEqual([HR_GROUP, 'p0', 'p1', 'p2']);
    expect(line.groups.find((g) => g.key === 'p1')!.members).toEqual([]);
  });

  it('reports who waits for whom', () => {
    const line = buildLine(chain, people);
    const state = new Map<string, 'confirmed' | 'stale' | 'unconfirmed'>([
      ['p3', 'confirmed'],
      ['p4', 'unconfirmed'],
      ['p2', 'unconfirmed'],
      ['p1', 'unconfirmed'],
      ['p0', 'unconfirmed'],
    ]);
    let progress = groupProgress(line, (p) => state.get(p)!);
    expect(progress.get('p2')).toMatchObject({
      state: 'partial',
      confirmed: 1,
      unconfirmed: 1,
      total: 2,
    });
    expect(progress.get('p1')!.state).toBe('waiting');
    expect(progress.get('p1')!.blockedBy).toEqual(['p2']);
    expect(progress.get(HR_GROUP)!.state).toBe('waiting');

    state.set('p4', 'confirmed');
    progress = groupProgress(line, (p) => state.get(p)!);
    expect(progress.get('p2')!.state).toBe('confirmed');
    expect(progress.get('p1')!.state).toBe('ready');

    // A stale confirmation puts the group back.
    state.set('p3', 'stale');
    progress = groupProgress(line, (p) => state.get(p)!);
    expect(progress.get('p2')).toMatchObject({ state: 'partial', stale: 1, confirmed: 1 });
    expect(progress.get('p1')!.state).toBe('waiting');
  });
});
