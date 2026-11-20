import { describe, expect, it } from 'vitest';
import {
  applyCollapse,
  buildTree,
  descendantsOfSeat,
  pathTo,
  trimToScope,
  wouldLoop,
  type ChartNode,
} from './tree';

const seat = (
  id: string,
  parentId: string | null,
  rank = 1,
  extra: Partial<ChartNode> = {},
): ChartNode => ({
  id,
  code: id,
  title: id,
  departmentId: 'd',
  gradeId: 'g',
  gradeCode: 'L1',
  gradeRank: rank,
  status: 'active',
  vacant: false,
  holderName: 'x',
  holderPersonId: 'p',
  parentId,
  inferred: false,
  isDepartmentHead: false,
  context: false,
  pending: null,
  ...extra,
});

const nodes = [
  seat('a', null, 0),
  seat('b', 'a', 2),
  seat('c', 'a', 1),
  seat('d', 'b', 3),
  seat('e', 'b', 3, { vacant: true }),
  seat('f', 'c', 3),
];

describe('tree', () => {
  it('orders siblings by grade rank then code, whatever the input order', () => {
    const t = buildTree([...nodes].reverse());
    expect(t.roots).toEqual(['a']);
    expect(t.children.get('a')).toEqual(['c', 'b']);
    expect(t.children.get('b')).toEqual(['d', 'e']);
  });

  it('finds descendants and the path from the root', () => {
    const t = buildTree(nodes);
    expect(descendantsOfSeat(t, 'a').sort()).toEqual(['b', 'c', 'd', 'e', 'f']);
    expect(pathTo(t, 'e')).toEqual(['a', 'b', 'e']);
  });

  it('detects a loop a new line would create (and refuses a seat as its own manager)', () => {
    const t = buildTree(nodes);
    expect(wouldLoop(t, 'a', 'd')).toBe(true);
    expect(wouldLoop(t, 'b', 'e')).toBe(true);
    expect(wouldLoop(t, 'b', 'b')).toBe(true);
    expect(wouldLoop(t, 'd', 'c')).toBe(false);
    expect(wouldLoop(t, 'f', 'a')).toBe(false);
  });

  it('cuts loops found in the data at one seat and reports them', () => {
    const t = buildTree([seat('p', 'q'), seat('q', 'r'), seat('r', 'p'), seat('s', null)]);
    expect(t.cycles).toEqual([['p', 'q', 'r']]);
    expect([...t.roots].sort()).toEqual(['p', 's']);
    expect(t.parentOf.get('p')).toBeNull();
  });

  it('treats a seat whose manager is not in the data as a root', () => {
    const t = buildTree([seat('x', 'gone')]);
    expect(t.roots).toEqual(['x']);
  });

  it('counts what a collapsed seat hides, vacant seats included', () => {
    const t = buildTree(nodes);
    const v = applyCollapse(t, new Set(['b']));
    expect(v.hidden.get('b')).toEqual({ seats: 2, vacant: 1 });
    expect([...v.visible].sort()).toEqual(['a', 'b', 'c', 'f']);
    // Collapsing a seat inside a collapsed seat changes nothing visible.
    expect(applyCollapse(t, new Set(['b', 'd'])).visible.size).toBe(4);
    // A collapsed seat with nothing below hides nothing.
    expect(applyCollapse(t, new Set(['f'])).hidden.size).toBe(0);
  });

  describe('scope trimming', () => {
    it("keeps the viewer's seats and their line upward as context only", () => {
      const out = trimToScope(nodes, new Set(['d', 'e']));
      expect(out.map((n) => n.id).sort()).toEqual(['a', 'b', 'd', 'e']);
      expect(out.find((n) => n.id === 'a')!.context).toBe(true);
      expect(out.find((n) => n.id === 'b')!.context).toBe(true);
      expect(out.find((n) => n.id === 'd')!.context).toBe(false);
      // Seats on other branches are gone.
      expect(out.some((n) => n.id === 'c' || n.id === 'f')).toBe(false);
    });

    it('shows nothing for a viewer with no seats in scope', () => {
      expect(trimToScope(nodes, new Set())).toEqual([]);
    });

    it('cuts the line where the manager is not part of the picture', () => {
      const out = trimToScope([seat('m', 'outside'), seat('k', 'm')], new Set(['k', 'm']));
      expect(out.find((n) => n.id === 'm')!.parentId).toBeNull();
      expect(buildTree(out).roots).toEqual(['m']);
    });

    it('does not mark seats in scope as context even when their manager is out of scope', () => {
      const out = trimToScope(nodes, new Set(['b', 'd', 'e']));
      expect(out.find((n) => n.id === 'b')!.context).toBe(false);
      expect(out.find((n) => n.id === 'a')!.context).toBe(true);
    });
  });
});
