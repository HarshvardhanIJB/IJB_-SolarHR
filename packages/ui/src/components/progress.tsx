'use client';

import { m } from 'motion/react';
import { useId, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';

export interface ProgressRingProps {
  /** 0–1 */
  value: number;
  size?: number;
  stroke?: number;
  label: string;
  children?: ReactNode;
  tone?: 'accent' | 'positive';
  className?: string | undefined;
}

/**
 * Progress ring. Transform-only: two half-arcs rotate inside half-plane clips, with round caps
 * drawn as dots that rotate to the arc ends.
 */
export function ProgressRing({
  value,
  size = 64,
  stroke = 6,
  label,
  children,
  tone = 'accent',
  className,
}: ProgressRingProps) {
  const spring = usePreset('smooth');
  const uid = useId().replace(/:/g, '');
  const clamped = Math.max(0, Math.min(1, value));
  const r = (size - stroke) / 2;
  const cx = size / 2;
  const a = Math.min(clamped, 0.5) * 360;
  const b = Math.max(clamped - 0.5, 0) * 360;
  const colour = tone === 'accent' ? 'stroke-accent' : 'stroke-positive';
  const fill = tone === 'accent' ? 'fill-accent' : 'fill-positive';
  // Left half arc (top → left → bottom) and right half arc (bottom → right → top)
  const leftArc = `M ${cx} ${cx - r} A ${r} ${r} 0 0 0 ${cx} ${cx + r}`;
  const rightArc = `M ${cx} ${cx + r} A ${r} ${r} 0 0 0 ${cx} ${cx - r}`;
  const origin = { originX: '50%', originY: '50%', transformBox: 'view-box' as const };
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      className={cn('relative inline-grid shrink-0 place-items-center', className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <defs>
          <clipPath id={`r${uid}`}>
            <rect x={cx} y={0} width={cx} height={size} />
          </clipPath>
          <clipPath id={`l${uid}`}>
            <rect x={0} y={0} width={cx} height={size} />
          </clipPath>
        </defs>
        <circle
          cx={cx}
          cy={cx}
          r={r}
          fill="none"
          strokeWidth={stroke}
          className="stroke-surface-3"
        />
        <g clipPath={`url(#r${uid})`}>
          <m.path
            d={leftArc}
            fill="none"
            strokeWidth={stroke}
            className={colour}
            style={origin}
            initial={false}
            animate={{ rotate: a }}
            transition={spring}
          />
        </g>
        <g clipPath={`url(#l${uid})`}>
          <m.path
            d={rightArc}
            fill="none"
            strokeWidth={stroke}
            className={colour}
            style={origin}
            initial={false}
            animate={{ rotate: b }}
            transition={spring}
          />
        </g>
        <m.g initial={false} animate={{ opacity: clamped > 0 ? 1 : 0 }} transition={spring}>
          <circle cx={cx} cy={stroke / 2} r={stroke / 2} className={fill} />
          <m.circle
            cx={cx}
            cy={stroke / 2}
            r={stroke / 2}
            className={fill}
            style={origin}
            initial={false}
            animate={{ rotate: clamped * 360 }}
            transition={spring}
          />
        </m.g>
      </svg>
      {children && <div className="absolute inset-0 grid place-items-center">{children}</div>}
    </div>
  );
}

export interface ProgressBarProps {
  value: number;
  label: string;
  tone?: 'accent' | 'positive' | 'warning' | 'negative';
  className?: string | undefined;
  showValue?: boolean;
}

/** Linear progress. Fill grows by scaleX (transform only). */
export function ProgressBar({ value, label, tone = 'accent', className }: ProgressBarProps) {
  const spring = usePreset('smooth');
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      className={cn('h-1.5 w-full overflow-hidden rounded-full bg-surface-3', className)}
    >
      <m.div
        className={cn(
          'h-full w-full origin-left rounded-full',
          tone === 'accent' && 'bg-accent-fill',
          tone === 'positive' && 'bg-positive',
          tone === 'warning' && 'bg-warning',
          tone === 'negative' && 'bg-negative',
        )}
        initial={false}
        animate={{ scaleX: clamped }}
        transition={spring}
      />
    </div>
  );
}
