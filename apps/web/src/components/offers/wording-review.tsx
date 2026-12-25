'use client';

import { Banner, Button, Card, CardHeader, Skeleton, formatDate } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';
import { trpc } from '../../trpc/client';
import { FigureList } from './figure-list';
import { useOffersError } from './hooks';

/**
 * What an approver reads before deciding: the letter as it will print and, when HR reworded it, each
 * paragraph against the standard letter with the figures typed into it. Reading it is logged, so it
 * opens by itself only while a reworded letter is waiting for a decision.
 */
export function WordingReview({
  offerId,
  versionNo,
  auto,
  reworded,
}: {
  offerId: string;
  versionNo: number;
  auto: boolean;
  reworded: boolean;
}) {
  const t = useTranslations('offers.review');
  const errorText = useOffersError();
  const review = trpc.offers.wording.review.useMutation();
  const asked = useRef<string | null>(null);
  const key = `${offerId}:${versionNo}`;
  useEffect(() => {
    if (!auto || asked.current === key) return;
    asked.current = key;
    review.mutate({ offerId, versionNo });
  }, [auto, key, offerId, versionNo, review]);
  // Another version than the one on screen is never shown.
  const data = review.data?.versionNo === versionNo ? review.data : null;

  return (
    <Card data-testid="wording-review">
      <CardHeader
        title={t('title')}
        subtitle={reworded ? t('reworded') : t('standard')}
        action={
          data ? undefined : (
            <Button
              size="sm"
              loading={review.isPending}
              onClick={() => review.mutate({ offerId, versionNo })}
              data-testid="show-wording"
            >
              {t('show')}
            </Button>
          )
        }
      />
      {review.isError && <Banner tone="negative" title={errorText(review.error)} />}
      {review.isPending && !data && <Skeleton className="h-40 w-full" />}
      {data && (
        <div className="flex flex-col gap-4">
          {data.edited && data.editedByName && data.editedAt && (
            <p className="text-callout text-text-2">
              {t('editedBy', { name: data.editedByName, date: formatDate(data.editedAt) })}
            </p>
          )}
          <FigureList figures={data.figures} />
          {data.changes.some((c) => c.kind !== 'same') && (
            <ul className="flex flex-col gap-2" data-testid="wording-changes">
              {data.changes.map((c, i) =>
                c.kind === 'same' ? null : (
                  <li key={i} className="rounded-control border border-border px-3 py-2">
                    <p className="text-caption font-medium text-text-2">{t(c.kind)}</p>
                    {c.kind === 'changed' && (
                      <p className="whitespace-pre-line text-callout text-text-2 line-through">
                        <span className="sr-only">{t('was')} </span>
                        {c.before}
                      </p>
                    )}
                    <p
                      className={`whitespace-pre-line text-callout ${
                        c.kind === 'removed' ? 'text-text-2 line-through' : ''
                      }`}
                    >
                      {c.text}
                    </p>
                  </li>
                ),
              )}
            </ul>
          )}
          <iframe
            title={t('letterFrame')}
            sandbox=""
            srcDoc={data.html}
            className="sh-paper aspect-[1/1.35] w-full rounded-control border border-border"
            data-testid="review-letter"
          />
        </div>
      )}
    </Card>
  );
}
