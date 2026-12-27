'use client';

import {
  Badge,
  Banner,
  Button,
  Skeleton,
  SearchField,
  toast,
  type Tone,
  ConfirmDialog,
} from '@solarhr/ui';
import { UserPlus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import type { ReviewView } from '../hooks';
import { useDebounced } from './common';
import { LoadError } from '../../load-error';
import { useAsk } from '../../use-ask';

const NOMINATION_TONE: Record<ReviewView['nominations'][number]['status'], Tone> = {
  nominated: 'accent',
  approved: 'positive',
  declined: 'negative',
};

/** The people the person asks for feedback: nominate by name, see the manager's decision, withdraw. */
export function NominationsSection({ review }: { review: ReviewView }) {
  const t = useTranslations('performanceReviews.nominate');
  const status = useTranslations('performance.common.nominationStatus');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [q, setQ] = useState('');
  const removing = useAsk<{ id: string; name: string }>();
  const settled = useDebounced(q.trim(), 300);
  const search = trpc.performance.colleagues.search.useQuery(
    { q: settled, limit: 8 },
    { enabled: settled.length >= 2 && review.can.nominate, retry: false },
  );

  const refresh = () => {
    nominate.reset();
    withdraw.reset();
    void utils.performance.reviews.mine.invalidate();
    void utils.performance.work.invalidate();
  };
  const nominate = trpc.performance.reviews.nominate.useMutation({
    onSuccess: () => {
      setQ('');
      toast({ title: t('nominated'), tone: 'positive' });
      refresh();
    },
  });
  const withdraw = trpc.performance.reviews.withdraw.useMutation({
    onSuccess: () => {
      toast({ title: t('withdrawn'), tone: 'positive' });
      refresh();
    },
  });

  const { peersMin, peersMax, peersNamed, anonymousMin } = review.template;
  const counted = review.nominations.filter((n) => n.status !== 'declined').length;
  const full = counted >= peersMax;
  const already = new Set(review.nominations.map((n) => n.peerPersonId));
  const found = (search.data ?? []).filter((c) => !already.has(c.personId));
  const failure = nominate.error ?? withdraw.error ?? null;

  return (
    <div className="flex flex-col gap-4" data-testid="nominations">
      <div className="flex flex-col gap-1 text-callout text-text-2">
        <p data-testid="peers-rule">{t('rule', { min: peersMin, max: peersMax })}</p>
        <p data-testid="peers-visibility">
          {peersNamed ? t('named') : t('anonymous', { count: anonymousMin })}
        </p>
        <p>{t('approval')}</p>
      </div>

      {review.nominations.length === 0 ? (
        <p className="text-body text-text-2" data-testid="nominations-empty">
          {t('none')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('listLabel')}>
          {review.nominations.map((n) => (
            <li
              key={n.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-surface p-3"
              data-testid="nomination"
              data-status={n.status}
            >
              <div className="min-w-0">
                <p className="text-body font-medium">{n.peerName}</p>
                {n.status === 'declined' && n.reason && (
                  <p className="text-callout text-text-2" data-testid="nomination-reason">
                    {t('declinedReason', { reason: n.reason })}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={NOMINATION_TONE[n.status]}>{status(n.status)}</Badge>
                {n.status === 'nominated' && review.can.nominate && (
                  <Button
                    size="sm"
                    leading={<X />}
                    loading={withdraw.isPending && withdraw.variables?.nominationId === n.id}
                    onClick={() => removing.ask({ id: n.id, name: n.peerName })}
                    aria-label={t('withdrawLabel', { name: n.peerName })}
                    data-testid="withdraw-nomination"
                  >
                    {t('withdraw')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {counted < peersMin && review.can.nominate && (
        <p className="text-callout text-text-2" data-testid="peers-short">
          {t('short', { count: peersMin - counted })}
        </p>
      )}

      {failure && <Banner tone="negative" title={errorText(failure)} />}

      {!review.can.nominate ? (
        <p className="text-callout text-text-2" data-testid="nominations-closed">
          {t('closed')}
        </p>
      ) : full ? (
        <p className="text-callout text-text-2" data-testid="nominations-full">
          {t('full', { max: peersMax })}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <SearchField
            value={q}
            onValueChange={setQ}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchLabel')}
            data-testid="peer-search"
          />
          {search.isError && <LoadError query={search} title={errorText(search.error)} />}
          {settled.length < 2 ? (
            <p className="text-callout text-text-2">{t('typeMore')}</p>
          ) : search.isLoading ? (
            <Skeleton className="h-12 w-full" rounded="card" />
          ) : search.isLoadingError ? null : found.length === 0 ? (
            <p className="text-callout text-text-2" data-testid="peer-no-match">
              {t('noMatches')}
            </p>
          ) : (
            <ul
              className="flex flex-col gap-2"
              aria-label={t('resultsLabel')}
              data-testid="peer-results"
            >
              {found.map((c) => (
                <li
                  key={c.personId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-surface p-3"
                  data-testid="peer-result"
                  data-id={c.personId}
                >
                  <div className="min-w-0">
                    <p className="text-body font-medium">{c.name}</p>
                    {c.title && <p className="text-callout text-text-2">{c.title}</p>}
                  </div>
                  <Button
                    size="sm"
                    leading={<UserPlus />}
                    loading={nominate.isPending && nominate.variables?.peerPersonId === c.personId}
                    onClick={() =>
                      nominate.mutate({ reviewId: review.reviewId, peerPersonId: c.personId })
                    }
                    aria-label={t('nominateLabel', { name: c.name })}
                    data-testid="nominate-peer"
                  >
                    {t('nominate')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <ConfirmDialog
        open={removing.asked !== null}
        onOpenChange={removing.onOpenChange}
        title={t('withdrawTitle', { name: removing.asked?.name ?? '' })}
        description={t('withdrawText')}
        confirmLabel={t('withdraw')}
        destructive
        onConfirm={() => withdraw.mutate({ nominationId: removing.asked!.id })}
      />
    </div>
  );
}
