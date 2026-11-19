'use client';

import { cn } from '@solarhr/ui';
import { encode } from 'uqr';
import { useMemo } from 'react';

/**
 * Renders `value` as a QR code in an SVG. Always dark on a light "paper" tile, in either theme,
 * because scanners read dark-on-light reliably. Candidate for the design system.
 */
export function QrCode({
  value,
  label,
  className,
}: {
  value: string;
  label: string;
  className?: string | undefined;
}) {
  const { path, size } = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: 0 });
    let d = '';
    qr.data.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { path: d, size: qr.size };
  }, [value]);

  return (
    <div className={cn('sh-paper inline-block rounded-card border border-border p-3', className)}>
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="crispEdges"
        className="size-44 text-text"
      >
        <path d={path} fill="currentColor" />
      </svg>
    </div>
  );
}
