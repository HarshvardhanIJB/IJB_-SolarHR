'use client';

import { ArrowDownRight, ArrowUpRight, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { formatCount } from '../lib/format';

export interface StatTileProps {
  label: ReactNode;
  value: number | bigint;
  format?: (n: number | bigint) => string;
  /** Change vs previous period, as a ratio (0.042 = +4.2%). */
  delta?: number;
  /** Label for the delta, e.g. "vs October". */
  deltaLabel?: string;
  /** For metrics where down is good (attrition, cost). */
  invertDelta?: boolean;
  hint?: ReactNode;
  /** Small inline visual (sparkline) below the number. */
  visual?: ReactNode;
  /** Tiles open their report. */
  href?: string;
  onOpen?: () => void;
  className?: string | undefined;
  linkComponent?: React.ElementType;
}

/** Stat tile: one number that matters, its change, and a door to the report. */
export function StatTile({
  label,
  value,
  format,
  delta,
  deltaLabel,
  invertDelta,
  hint,
  visual,
  href,
  onOpen,
  className,
  linkComponent: LinkComp = 'a',
}: StatTileProps) {
  const up = (delta ?? 0) >= 0;
  const good = invertDelta ? !up : up;
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="text-callout font-medium text-text-2">{label}</p>
        {(href || onOpen) && (
          <ChevronRight
            aria-hidden="true"
            className="size-4 text-text-3 transition-transform duration-200 group-hover:translate-x-0.5"
          />
        )}
      </div>
      {/* The final figure at once: a number that counts up cannot be read. */}
      <p className="num mt-2 text-title-1">{(format ?? formatCount)(value)}</p>
      {(delta !== undefined || hint) && (
        <p className="mt-1 flex items-center gap-1.5 text-callout text-text-2">
          {delta !== undefined && (
            <span
              className={cn(
                'num inline-flex items-center gap-0.5 font-medium',
                good ? 'text-positive-ink' : 'text-negative-ink',
              )}
            >
              {up ? (
                <ArrowUpRight aria-hidden="true" className="size-3.5" />
              ) : (
                <ArrowDownRight aria-hidden="true" className="size-3.5" />
              )}
              {(Math.abs(delta) * 100).toFixed(1)}%
            </span>
          )}
          {deltaLabel && <span>{deltaLabel}</span>}
          {hint}
        </p>
      )}
      {visual && <div className="mt-3">{visual}</div>}
    </>
  );
  const cls = cn(
    'group block rounded-card border border-border bg-surface p-5 text-left text-text',
    (href || onOpen) &&
      'transition-[transform,border-color] duration-150 ease-snappy hover:border-border-strong active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
    className,
  );
  if (href)
    return (
      <LinkComp href={href} className={cls}>
        {body}
      </LinkComp>
    );
  if (onOpen)
    return (
      <button type="button" onClick={onOpen} className={cn(cls, 'w-full')}>
        {body}
      </button>
    );
  return <div className={cls}>{body}</div>;
}
