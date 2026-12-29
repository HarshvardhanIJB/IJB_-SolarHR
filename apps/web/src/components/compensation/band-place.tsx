'use client';

import { cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { rupees, type PayOverview } from './hooks';

type Place = NonNullable<NonNullable<PayOverview['current']>['place']>;

/**
 * Where a pay sits in the band of the grade, in fifths (never the amount): five segments, the
 * fifth the pay is in filled; "below" and "above" light the end that is passed.
 */
export function BandPlaceView({
  place,
  band,
}: {
  place: Place | null | undefined;
  band?: { minPaise: string; maxPaise: string } | null | undefined;
}) {
  const t = useTranslations('compensation.band');
  if (!place) return <span className="text-text-2">{t('noBand')}</span>;
  const label =
    place.state === 'within' && place.fifth
      ? t('fifth', { n: place.fifth, state: t('state.within') })
      : t(`state.${place.state}` as never);
  return (
    <div
      className="flex flex-col gap-1"
      data-testid="band-place"
      data-state={place.state}
      data-fifth={place.fifth ?? ''}
    >
      <div className="flex gap-1" role="img" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <span
            key={n}
            className={cn(
              'h-2 flex-1 rounded-full',
              place.state === 'within' && place.fifth === n
                ? 'bg-primary-fill'
                : place.state === 'below' && n === 1
                  ? 'bg-warning'
                  : place.state === 'above' && n === 5
                    ? 'bg-warning'
                    : 'bg-surface-3',
            )}
          />
        ))}
      </div>
      <div className="flex items-baseline justify-between gap-2 text-caption text-text-2">
        <span>{label}</span>
        {band && (
          <span className="num">
            {place.band?.gradeCode} · {rupees(band.minPaise)} – {rupees(band.maxPaise)}
          </span>
        )}
      </div>
    </div>
  );
}
