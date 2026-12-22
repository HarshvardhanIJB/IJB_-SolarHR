'use client';

import { labelOf, type RatingStep } from '@solarhr/module-performance/client';
import { EmptyState, Sheet, SheetContent, Skeleton, Timeline } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import type { CalibrationRow } from './model';
import { LoadError } from '../../load-error';

/** A moment, read in the organisation's own time zone (India). */
const stamp = (at: string): string =>
  new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(at));

/** The changes made to one rating in calibration: who, when, from what to what, and why. */
export function HistorySheet({
  row,
  scale,
  open,
  onOpenChange,
}: {
  row: CalibrationRow | null;
  scale: RatingStep[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('performanceCycles.calibration');
  const errorText = useErrorText();
  const review = trpc.performance.reviews.get.useQuery(
    { reviewId: row?.reviewId ?? '' },
    { enabled: open && row !== null, retry: false },
  );
  const nameOf = (rating: number | null) =>
    rating === null ? t('historyNoPrevious') : (labelOf(scale, rating) ?? String(rating));
  const items = [...(review.data?.calibrations ?? [])].reverse().map((entry, index) => ({
    id: `${entry.at}-${index}`,
    title: t('historyChange', { from: nameOf(entry.fromRating), to: nameOf(entry.toRating) }),
    time: stamp(entry.at),
    dateTime: entry.at,
    ...(entry.byName ? { actor: entry.byName } : {}),
    body: entry.reason,
  }));

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('historyTitle', { name: row?.name ?? '' })}
        description={t('historyText')}
      >
        <div data-testid="history-sheet">
          {review.isError && <LoadError query={review} title={errorText(review.error)} />}
          {review.isLoading ? (
            <Skeleton className="h-32" rounded="card" />
          ) : review.isLoadingError ? null : items.length === 0 ? (
            <EmptyState compact illustration="done" title={t('historyEmpty')} />
          ) : (
            <Timeline items={items} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
