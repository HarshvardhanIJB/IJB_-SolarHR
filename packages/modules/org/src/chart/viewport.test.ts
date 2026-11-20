import { describe, expect, it } from 'vitest';
import { generateOrg } from './fixture';
import { layoutChart } from './layout';
import {
  fitView,
  focusView,
  freeArea,
  intersects,
  minimapGeometry,
  reservedRects,
  revealView,
  toChart,
  toScreen,
  topView,
  visibleRect,
  zoomAround,
  ZOOM_LIMITS,
} from './viewport';

const viewport = { w: 1200, h: 720 };
const insets = { top: 64, right: 0, bottom: 168, left: 0 };

describe('viewport', () => {
  it('fits the whole chart in the free area, centred, without zooming in past 100%', () => {
    const small = fitView({ w: 300, h: 200 }, viewport, insets);
    expect(small.scale).toBe(1);
    const big = fitView({ w: 6000, h: 3000 }, viewport, insets);
    expect(big.scale).toBeLessThan(0.3);
    const free = freeArea(viewport, insets);
    const r = toScreen(big, { x: 0, y: 0, w: 6000, h: 3000 });
    expect(r.x).toBeGreaterThanOrEqual(free.x);
    expect(r.y).toBeGreaterThanOrEqual(free.y);
    expect(r.x + r.w).toBeLessThanOrEqual(free.x + free.w);
    expect(r.y + r.h).toBeLessThanOrEqual(free.y + free.h);
  });

  it('keeps every seat clear of the overlay controls after fitting (51 and 500 seats)', () => {
    for (const seats of [51, 500]) {
      const org = generateOrg({ seats });
      const layout = layoutChart({ nodes: org.nodes, departments: org.departments });
      const view = fitView({ w: layout.width, h: layout.height }, viewport, insets);
      const reserved = reservedRects(viewport, insets);
      expect(view.scale).toBeGreaterThan(0);
      for (const seat of layout.seats) {
        const screen = toScreen(view, seat);
        expect(Number.isFinite(screen.x)).toBe(true);
        for (const area of reserved) {
          expect(intersects(screen, area), `${seat.id} under a control`).toBe(false);
        }
      }
    }
  });

  it('puts a focused seat in the middle of the free area, clear of the controls', () => {
    const org = generateOrg({ seats: 120 });
    const layout = layoutChart({ nodes: org.nodes, departments: org.departments });
    const target = layout.seats[77]!;
    const view = focusView(target, viewport, insets, 1);
    const screen = toScreen(view, target);
    const free = freeArea(viewport, insets);
    expect(screen.x).toBeGreaterThanOrEqual(free.x);
    expect(screen.y).toBeGreaterThanOrEqual(free.y);
    expect(screen.x + screen.w).toBeLessThanOrEqual(free.x + free.w);
    expect(screen.y + screen.h).toBeLessThanOrEqual(free.y + free.h);
    for (const area of reservedRects(viewport, insets))
      expect(intersects(screen, area)).toBe(false);
  });

  it('opens a big chart with its first seat at the top centre, clear of the controls', () => {
    const root = { x: 2000, y: 0, w: 212, h: 84 };
    const view = topView(root, viewport, insets, 0.6);
    const screen = toScreen(view, root);
    expect(screen.y).toBeGreaterThanOrEqual(insets.top);
    expect(screen.x + screen.w / 2).toBeCloseTo(viewport.w / 2, 5);
  });

  it('reveals a seat with the smallest move and leaves a visible seat alone', () => {
    const view = { x: 0, y: 100, scale: 1 };
    const inside = { x: 300, y: 200, w: 212, h: 84 };
    expect(revealView(view, inside, viewport, insets)).toBe(view);
    const below = { x: 300, y: 900, w: 212, h: 84 };
    const moved = revealView(view, below, viewport, insets);
    expect(moved.y).toBeLessThan(view.y);
    const screen = toScreen(moved, below);
    expect(screen.y + screen.h).toBeLessThanOrEqual(viewport.h - insets.bottom);
    expect(moved.x).toBe(view.x);
  });

  it('zooms around a point so the point stays put, within limits', () => {
    const view = { x: 40, y: 20, scale: 0.5 };
    const anchor = { x: 600, y: 300 };
    const before = toChart(view, anchor);
    const next = zoomAround(view, 1.6, anchor);
    const after = toChart(next, anchor);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    expect(zoomAround(view, 100, anchor).scale).toBe(ZOOM_LIMITS.max);
    expect(zoomAround(view, 0.0001, anchor).scale).toBe(ZOOM_LIMITS.min);
  });

  it('finds the visible window in chart space (for rendering only what is seen)', () => {
    const view = { x: -400, y: -200, scale: 0.5 };
    const win = visibleRect(view, viewport);
    expect(win).toEqual({ x: 800, y: 400, w: 2400, h: 1440 });
    expect(visibleRect(view, viewport, 100).x).toBe(600);
  });

  it('scales the minimap to its box', () => {
    const g = minimapGeometry({ w: 4000, h: 1000 }, 200, 120);
    expect(g.w).toBe(200);
    expect(g.h).toBe(50);
  });
});
