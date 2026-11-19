import { cn } from '../lib/cn';

/** Tiny trend line for stat tiles. Decorative: the tile carries the number. Pure SVG, no library. */
export function Sparkline({
  values,
  className,
  tone = 'accent',
}: {
  values: number[];
  className?: string | undefined;
  tone?: 'accent' | 'positive' | 'negative';
}) {
  if (values.length < 2) return null;
  const w = 120;
  const h = 32;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map(
    (v, i) => [(i / (values.length - 1)) * w, h - 2 - ((v - min) / span) * (h - 4)] as const,
  );
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1]!;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={cn('h-8 w-full overflow-visible', className)}
    >
      <path
        d={d}
        fill="none"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn(
          tone === 'accent' && 'stroke-accent',
          tone === 'positive' && 'stroke-positive',
          tone === 'negative' && 'stroke-negative',
        )}
      />
      <circle
        cx={last[0]}
        cy={last[1]}
        r="2.5"
        className={cn(
          tone === 'accent' && 'fill-accent',
          tone === 'positive' && 'fill-positive',
          tone === 'negative' && 'fill-negative',
        )}
      />
    </svg>
  );
}
