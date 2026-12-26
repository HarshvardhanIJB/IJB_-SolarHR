'use client';

import { Badge } from '@solarhr/ui';
import { plotPositions, type PlotFence } from '@solarhr/module-attendance/client';
import { useTranslations } from 'next-intl';
import { CheckInPhotoButton } from './check-in-photo';
import { formatClock, type PlacedEvent } from './hooks';

/*
 * Where punches and check-ins were made, drawn from the stored shapes alone: no map and no tile
 * service, so positions never leave the product. Every point is also written out as coordinates.
 */

export interface PlacedRow {
  event: PlacedEvent;
  /** The person, on a site's page. */
  name?: string;
}

/** The drawing and the list share the numbers: only an event with a position gets one. */
export function PlacesView({ rows, timeZone }: { rows: PlacedRow[]; timeZone: string }) {
  const t = useTranslations('attendance.places');
  const placed = rows.filter((row) => row.event.position);
  const numberOf = new Map(placed.map((row, i) => [row.event.id, i + 1]));
  const fences = [
    ...new Map(
      rows.flatMap((row) =>
        row.event.fence ? [[JSON.stringify(row.event.fence), row.event.fence as PlotFence]] : [],
      ),
    ).values(),
  ];
  const plot = plotPositions(
    placed.map((row) => row.event.position!),
    fences,
  );

  return (
    <div className="flex flex-col gap-4">
      {plot && placed.length > 0 ? (
        <svg
          viewBox={`0 0 ${plot.size} ${plot.size}`}
          role="img"
          aria-label={t('drawing', { metres: plot.spanM })}
          className="mx-auto aspect-square w-full max-w-80 rounded-card bg-surface-2"
          data-testid="places-drawing"
        >
          {plot.circles.map((c, i) => (
            <circle
              key={`c${i}`}
              cx={c.x}
              cy={c.y}
              r={c.r}
              className="fill-accent-wash stroke-accent-ink"
              strokeWidth="1.5"
              data-testid="fence"
            />
          ))}
          {plot.polygons.map((p, i) => (
            <polygon
              key={`p${i}`}
              points={p.points}
              className="fill-accent-wash stroke-accent-ink"
              strokeWidth="1.5"
              data-testid="fence"
            />
          ))}
          {plot.points.map((point, i) => (
            <g key={placed[i]!.event.id} data-testid="place-point">
              <circle
                cx={point.x}
                cy={point.y}
                r="9"
                className={
                  placed[i]!.event.locationStatus === 'outside'
                    ? 'fill-warning-wash stroke-warning-ink'
                    : 'fill-surface stroke-text'
                }
                strokeWidth="1.5"
              />
              <text
                x={point.x}
                y={point.y}
                textAnchor="middle"
                dominantBaseline="central"
                className="fill-text text-caption"
              >
                {i + 1}
              </text>
            </g>
          ))}
        </svg>
      ) : (
        <p className="text-callout text-text-2">{t('noDrawing')}</p>
      )}

      <ol className="flex flex-col divide-y divide-border" data-testid="places-list">
        {rows.map(({ event, name }) => (
          <li key={event.id} className="flex gap-3 py-2">
            <span
              aria-hidden="true"
              className="num w-6 shrink-0 text-right text-callout text-text-2"
            >
              {numberOf.get(event.id) ?? '–'}
            </span>
            <div className="min-w-0 flex-1 text-callout">
              <p className="flex flex-wrap items-center gap-2">
                <span className="num font-medium">{formatClock(event.at, timeZone)}</span>
                {name && <span className="font-medium">{name}</span>}
                <span>
                  {event.type === 'check_in' ? t('checkIn') : t(event.direction as 'in' | 'out')}
                </span>
                {event.locationStatus && (
                  <Badge
                    tone={
                      event.locationStatus === 'inside'
                        ? 'positive'
                        : event.locationStatus === 'outside'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {t(`status.${event.locationStatus as 'inside'}`)}
                  </Badge>
                )}
              </p>
              {(event.place || event.note) && (
                <p className="break-words text-text-2">
                  {[event.place, event.note].filter(Boolean).join(' · ')}
                </p>
              )}
              <p className="num text-text-2">
                {event.position
                  ? [
                      t('coordinates', {
                        lat: event.position.lat.toFixed(5),
                        lng: event.position.lng.toFixed(5),
                      }),
                      t('accuracy', { metres: event.position.accuracyM }),
                      event.distanceM === null ? null : t('distance', { metres: event.distanceM }),
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : t('notRecorded')}
              </p>
              {event.hasPhoto && <CheckInPhotoButton checkInId={event.id} />}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
