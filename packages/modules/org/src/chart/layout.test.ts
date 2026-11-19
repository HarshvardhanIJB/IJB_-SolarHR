import { describe, expect, it } from 'vitest';
import { generateOrg } from './fixture';
import { layoutChart, type ChartLayout, type Rect } from './layout';
import type { ChartNode } from './tree';

const seat = (
  id: string,
  parentId: string | null,
  departmentId: string,
  extra: Partial<ChartNode> = {},
): ChartNode => ({
  id,
  code: id.toUpperCase(),
  title: `Seat ${id}`,
  departmentId,
  gradeId: 'g',
  gradeCode: 'L1',
  gradeRank: 1,
  status: 'active',
  vacant: false,
  holderName: `Person ${id}`,
  holderPersonId: `p-${id}`,
  parentId,
  inferred: false,
  isDepartmentHead: false,
  context: false,
  pending: null,
  ...extra,
});

const departments = [
  { id: 'a', name: 'Alpha', tint: 1 },
  { id: 'b', name: 'Beta', tint: 2 },
  { id: 'c', name: 'Gamma', tint: 3 },
];

const overlap = (p: Rect, q: Rect) =>
  p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;

function assertClean(layout: ChartLayout) {
  // No two cards overlap.
  const seats = layout.seats;
  for (let i = 0; i < seats.length; i++) {
    for (let j = i + 1; j < seats.length; j++) {
      expect(overlap(seats[i]!, seats[j]!), `${seats[i]!.id} overlaps ${seats[j]!.id}`).toBe(false);
    }
  }
  // Every card sits inside its own cluster and in no other cluster.
  const blocks = new Map(layout.blocks.map((b) => [b.id, b]));
  for (const s of seats) {
    const own = blocks.get(s.blockId)!;
    expect(s.x).toBeGreaterThanOrEqual(own.x);
    expect(s.y).toBeGreaterThanOrEqual(own.y);
    expect(s.x + s.w).toBeLessThanOrEqual(own.x + own.w);
    expect(s.y + s.h).toBeLessThanOrEqual(own.y + own.h);
    for (const b of layout.blocks) {
      if (b.id !== own.id) expect(overlap(s, b), `${s.id} inside block ${b.id}`).toBe(false);
    }
  }
  // Clusters never overlap each other and everything is inside the reported size.
  for (let i = 0; i < layout.blocks.length; i++) {
    const a = layout.blocks[i]!;
    expect(a.x + a.w).toBeLessThanOrEqual(layout.width + 0.001);
    expect(a.y + a.h).toBeLessThanOrEqual(layout.height + 0.001);
    for (let j = i + 1; j < layout.blocks.length; j++) {
      expect(overlap(a, layout.blocks[j]!), `${a.id} overlaps ${layout.blocks[j]!.id}`).toBe(false);
    }
  }
  // Connector lines never pass through a card that is not one of their two ends.
  const rects = new Map(seats.map((s) => [s.id, s]));
  for (const e of layout.edges) {
    for (let k = 0; k + 1 < e.points.length; k++) {
      const a = e.points[k]!;
      const b = e.points[k + 1]!;
      const seg: Rect = {
        x: Math.min(a.x, b.x) + 0.5,
        y: Math.min(a.y, b.y) + 0.5,
        w: Math.abs(a.x - b.x) - 1,
        h: Math.abs(a.y - b.y) - 1,
      };
      if (seg.w < 0 || seg.h < 0) continue;
      for (const s of seats) {
        if (s.id === e.from || s.id === e.to) continue;
        expect(
          overlap({ ...seg, w: Math.max(seg.w, 0.01), h: Math.max(seg.h, 0.01) }, s),
          `${e.id} crosses ${s.id}`,
        ).toBe(false);
      }
    }
    void rects;
  }
}

const sample = (): ChartNode[] => [
  seat('ceo', null, 'a', { gradeRank: 0 }),
  seat('fin', 'ceo', 'b'),
  seat('f1', 'fin', 'b'),
  seat('f2', 'fin', 'b'),
  seat('f3', 'fin', 'b'),
  seat('f4', 'fin', 'b'),
  seat('eng', 'ceo', 'c'),
  seat('e1', 'eng', 'c'),
  seat('e2', 'e1', 'c'),
  seat('e3', 'e1', 'c'),
  seat('cfo-a', 'ceo', 'a'),
  seat('hr1', 'eng', 'a'),
];

describe('layoutChart', () => {
  it('is deterministic and independent of input order', () => {
    const a = layoutChart({ nodes: sample(), departments });
    const b = layoutChart({ nodes: [...sample()].reverse(), departments });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(layoutChart({ nodes: sample(), departments }))).toBe(JSON.stringify(a));
  });

  it('places every seat once, without overlaps, clusters holding only their own seats', () => {
    const layout = layoutChart({ nodes: sample(), departments });
    expect(layout.seats).toHaveLength(12);
    expect(new Set(layout.seats.map((s) => s.id)).size).toBe(12);
    assertClean(layout);
  });

  it('puts a seat above its reports and draws one line per seat that has a manager', () => {
    const layout = layoutChart({ nodes: sample(), departments });
    const y = new Map(layout.seats.map((s) => [s.id, s.y]));
    expect(y.get('ceo')!).toBeLessThan(y.get('fin')!);
    expect(y.get('fin')!).toBeLessThan(y.get('f1')!);
    expect(layout.edges).toHaveLength(11);
    expect(layout.edges.find((e) => e.id === 'fin>f1')).toBeTruthy();
  });

  it('keeps departments as separate clusters with counts', () => {
    const nodes = sample();
    nodes.find((n) => n.id === 'f2')!.vacant = true;
    nodes.find((n) => n.id === 'f2')!.holderPersonId = null;
    nodes.find((n) => n.id === 'f2')!.holderName = null;
    nodes.find((n) => n.id === 'f3')!.status = 'frozen';
    const layout = layoutChart({ nodes, departments });
    const fin = layout.blocks.find((b) => b.id === 'fin')!;
    expect(fin.departmentName).toBe('Beta');
    expect(fin.counts).toEqual({ seats: 5, filled: 3, vacant: 1, held: 1 });
    // CEO and its same-department report are one cluster; the other departments are their own.
    expect(layout.blocks.find((b) => b.id === 'ceo')!.seatIds).toEqual(['ceo', 'cfo-a']);
  });

  it('collapses a subtree and counts what is hidden', () => {
    const full = layoutChart({ nodes: sample(), departments });
    const collapsed = layoutChart({
      nodes: sample(),
      departments,
      collapsedSeats: new Set(['eng']),
    });
    const eng = collapsed.seats.find((s) => s.id === 'eng')!;
    expect(eng.hiddenSeats).toBe(4); // e1, e2, e3, hr1
    expect(collapsed.seats.find((s) => s.id === 'e1')).toBeUndefined();
    expect(collapsed.seats.length).toBe(full.seats.length - 4);
    expect(collapsed.edges.find((e) => e.to === 'hr1')).toBeUndefined();
    assertClean(collapsed);
  });

  it('counts hidden vacancies', () => {
    const nodes = sample();
    const e2 = nodes.find((n) => n.id === 'e2')!;
    e2.vacant = true;
    e2.holderName = null;
    e2.holderPersonId = null;
    const layout = layoutChart({ nodes, departments, collapsedSeats: new Set(['e1']) });
    expect(layout.seats.find((s) => s.id === 'e1')).toMatchObject({
      hiddenSeats: 2,
      hiddenVacant: 1,
    });
  });

  it('collapses a department to one summary block that keeps its lines', () => {
    const layout = layoutChart({
      nodes: sample(),
      departments,
      collapsedDepartments: new Set(['c']),
    });
    const block = layout.blocks.find((b) => b.departmentId === 'c')!;
    expect(block.collapsed).toBe(true);
    expect(block.counts.seats).toBe(4);
    expect(layout.seats.some((s) => s.blockId === block.id)).toBe(false);
    // Its report in another department still hangs below it.
    expect(layout.edges.some((e) => e.from === 'eng' && e.to === 'hr1')).toBe(true);
    assertClean(layout);
  });

  it('cuts a loop in the data instead of failing, and reports it', () => {
    const nodes = [seat('x', 'z', 'a'), seat('y', 'x', 'a'), seat('z', 'y', 'a')];
    const layout = layoutChart({ nodes, departments });
    expect(layout.seats).toHaveLength(3);
    expect(layout.cycles).toEqual([['x', 'y', 'z']]);
    assertClean(layout);
  });

  it('shows several roots side by side (a trimmed tree)', () => {
    const nodes = [
      seat('r1', null, 'a'),
      seat('r2', null, 'b'),
      seat('k1', 'r1', 'a'),
      seat('k2', 'r2', 'b'),
    ];
    const layout = layoutChart({ nodes, departments });
    expect(layout.blocks).toHaveLength(2);
    assertClean(layout);
  });

  it('hangs many childless reports in columns beside a spine', () => {
    const nodes = [seat('h', null, 'a')];
    for (let i = 0; i < 12; i++) nodes.push(seat(`m${String(i).padStart(2, '0')}`, 'h', 'a'));
    const layout = layoutChart({ nodes, departments });
    const columns = new Set(layout.seats.filter((s) => s.id !== 'h').map((s) => s.x));
    expect(columns.size).toBe(4);
    // Narrower than the same twelve cards in one row (12 × 228).
    expect(layout.width).toBeLessThan(12 * 228);
    assertClean(layout);
  });

  it('stays clean for generated organisations of 51 and 500 seats', () => {
    for (const seats of [51, 500]) {
      const org = generateOrg({ seats });
      const layout = layoutChart({ nodes: org.nodes, departments: org.departments });
      expect(layout.seats).toHaveLength(seats);
      assertClean(layout);
    }
  });

  it('lays out 500 seats quickly (pure computation)', () => {
    const org = generateOrg({ seats: 500 });
    const start = performance.now();
    layoutChart({ nodes: org.nodes, departments: org.departments });
    expect(performance.now() - start).toBeLessThan(200);
  });
});
