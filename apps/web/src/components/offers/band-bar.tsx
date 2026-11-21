'use client';

import { useTranslations } from 'next-intl';
import { rupees } from './hooks';

/** The grade band as a bar with a marker where the proposal sits; outside the band the marker rests at the end it passed. */
export function OfferBandBar({
  band,
  place,
}: {
  band: { minPaise: string; maxPaise: string };
  place: { state: string; basisPoints: number } | null;
}) {
  const t = useTranslations('offers.checks');
  const state = place?.state ?? 'none';
  const pct = state === 'below' ? 0 : state === 'above' ? 100 : (place?.basisPoints ?? 0) / 100;
  return (
    <div className="flex flex-col gap-1.5" data-testid="band-bar" data-state={state}>
      <div
        className="relative h-2 rounded-full bg-surface-3"
        role="img"
        aria-label={t(`band.${state}` as never)}
      >
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-accent-soft"
          style={{ width: `${pct}%` }}
        />
        <span
          className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent-fill ring-2 ring-surface"
          style={{ left: `${pct}%` }}
        />
      </div>
      <div className="flex justify-between text-caption text-text-2">
        <span className="num">{rupees(band.minPaise)}</span>
        <span className="num">{rupees(band.maxPaise)}</span>
      </div>
    </div>
  );
}
