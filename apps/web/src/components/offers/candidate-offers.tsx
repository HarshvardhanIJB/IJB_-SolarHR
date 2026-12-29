'use client';

import { Badge, formatDate } from '@solarhr/ui';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { loose, OFFER_PATHS } from './hooks';

/** Only an offer waiting for the candidate's own reply stands out. */
const tone = {
  sent: 'warning',
  accepted: 'positive',
  declined: 'neutral',
  revision_requested: 'neutral',
  expired: 'neutral',
  withdrawn: 'neutral',
  withdrawal_pending: 'neutral',
} as const;

/** On the candidate's applications page: the offers sent to them, each one a link to read and reply. */
export function CandidateOffers() {
  const t = useTranslations('offers.portal');
  const ts = loose(useTranslations('offers.candidate.stateShort'));
  const list = trpc.offers.candidate.list.useQuery(undefined, { retry: false });
  const items = list.data ?? [];
  // Quiet when there are none; a failed read says so rather than hiding the offers.
  if (items.length === 0 && !list.isError) return null;
  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="my-offers-title"
      data-testid="candidate-offers"
    >
      <h2 id="my-offers-title" className="text-title-2">
        {t('title')}
      </h2>
      {list.isError && <LoadError query={list} />}
      <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
        {items.map((o) => (
          <li key={o.id}>
            <Link
              href={OFFER_PATHS.candidate(o.id)}
              className="flex items-center gap-3 p-4 hover:bg-row-hover focus-visible:outline-offset-[-2px] md:p-5"
              data-testid="candidate-offer-link"
            >
              <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="min-w-0">
                  <span className="block break-words text-headline">{o.openingTitle}</span>
                  {o.state === 'sent' && (
                    <span className="num block text-callout text-text-2">
                      {t('validUntil', { date: formatDate(o.validUntil) })}
                    </span>
                  )}
                </span>
                <Badge tone={tone[o.state as keyof typeof tone] ?? 'neutral'}>{ts(o.state)}</Badge>
              </span>
              <ChevronRight aria-hidden="true" className="size-[20px] shrink-0 text-text-2" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
