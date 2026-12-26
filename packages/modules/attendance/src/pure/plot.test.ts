import { describe, expect, it } from 'vitest';
import { plotPositions } from './plot';

const fence = { type: 'circle' as const, lat: 18.5204, lng: 73.8567, radiusM: 200 };

describe('plotPositions', () => {
  it('draws north up and east right, with the fence to scale', () => {
    const plot = plotPositions(
      [
        { lat: 18.5204 + 0.001, lng: 73.8567 },
        { lat: 18.5204, lng: 73.8567 + 0.001 },
      ],
      [fence],
    )!;
    const circle = plot.circles[0]!;
    expect(circle).toMatchObject({ x: 160, y: 160 });
    // 200 m radius, 400 m across, a tenth of margin each side.
    expect(plot.spanM).toBe(480);
    expect(circle.r).toBeCloseTo((200 / 480) * 320, 0);
    expect(plot.points[0]!.y).toBeLessThan(circle.y);
    expect(plot.points[1]!.x).toBeGreaterThan(circle.x);
  });

  it('widens to hold a point far outside, and copes with one point or none', () => {
    const far = plotPositions([{ lat: 18.55, lng: 73.8567 }], [fence])!;
    expect(far.points[0]!.y).toBeGreaterThan(0);
    expect(far.spanM).toBeGreaterThan(3000);
    const lone = plotPositions([{ lat: 23.9, lng: 71.2 }], [])!;
    expect(lone.points[0]).toEqual({ x: 160, y: 160 });
    expect(lone.spanM).toBe(120);
    expect(plotPositions([], [])).toBeNull();
  });

  it('draws a polygon fence from its own points', () => {
    const plot = plotPositions(
      [],
      [
        {
          type: 'polygon',
          points: [
            [27.53, 71.91],
            [27.55, 71.91],
            [27.55, 71.94],
          ],
        },
      ],
    )!;
    expect(plot.polygons[0]!.points.split(' ')).toHaveLength(3);
  });
});
