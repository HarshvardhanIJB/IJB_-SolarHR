/*
 * Placing positions and boundaries on a drawing without any map: metres east and north of a
 * centre, fitted into a square. At the size of a work site the flat approximation is exact enough,
 * and the coordinates are shown as text beside the drawing.
 */

export type PlotFence =
  | { type: 'circle'; lat: number; lng: number; radiusM: number }
  | { type: 'polygon'; points: [number, number][] };

export interface PlotPoint {
  lat: number;
  lng: number;
}

export interface Plot {
  /** The drawing is `size` by `size`; north is up. */
  size: number;
  circles: { x: number; y: number; r: number }[];
  polygons: { points: string }[];
  /** In the order given. */
  points: { x: number; y: number }[];
  /** Width of the drawing on the ground, in metres. */
  spanM: number;
}

const METRES_PER_DEGREE = 111_195;
/** The smallest ground width drawn, so that a single point is not magnified without end. */
const MIN_SPAN_M = 100;

export function plotPositions(
  points: readonly PlotPoint[],
  fences: readonly PlotFence[],
  size = 320,
): Plot | null {
  const first = fences[0];
  const origin =
    first === undefined
      ? points[0]
      : first.type === 'circle'
        ? first
        : { lat: first.points[0]![0], lng: first.points[0]![1] };
  if (!origin) return null;
  const shrink = Math.cos((origin.lat * Math.PI) / 180);
  const metres = (at: PlotPoint) => ({
    east: (at.lng - origin.lng) * METRES_PER_DEGREE * shrink,
    north: (at.lat - origin.lat) * METRES_PER_DEGREE,
  });

  const circles = fences.flatMap((f) =>
    f.type === 'circle' ? [{ ...metres(f), r: f.radiusM }] : [],
  );
  const polygons = fences.flatMap((f) =>
    f.type === 'polygon' ? [f.points.map(([lat, lng]) => metres({ lat, lng }))] : [],
  );
  const placed = points.map(metres);
  const corners = [
    ...placed,
    ...polygons.flat(),
    ...circles.flatMap((c) => [
      { east: c.east - c.r, north: c.north - c.r },
      { east: c.east + c.r, north: c.north + c.r },
    ]),
  ];
  const easts = corners.map((c) => c.east);
  const norths = corners.map((c) => c.north);
  const [minE, maxE] = [Math.min(...easts), Math.max(...easts)];
  const [minN, maxN] = [Math.min(...norths), Math.max(...norths)];
  // A margin of a tenth on each side, so nothing sits on the edge.
  const span = Math.max(maxE - minE, maxN - minN, MIN_SPAN_M) * 1.2;
  const scale = size / span;
  const centreE = (minE + maxE) / 2;
  const centreN = (minN + maxN) / 2;
  const round = (n: number) => Math.round(n * 10) / 10;
  const screen = (at: { east: number; north: number }) => ({
    x: round(size / 2 + (at.east - centreE) * scale),
    y: round(size / 2 - (at.north - centreN) * scale),
  });
  return {
    size,
    circles: circles.map((c) => ({ ...screen(c), r: round(c.r * scale) })),
    polygons: polygons.map((list) => ({
      points: list
        .map(screen)
        .map((p) => `${p.x},${p.y}`)
        .join(' '),
    })),
    points: placed.map(screen),
    spanM: Math.round(span),
  };
}
