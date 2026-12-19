'use client';

import { Badge, Card, formatDate } from '@solarhr/ui';
import { ChevronRight, Gift } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { loose, OFFER_PATHS } from './hooks';

const tone = {
  sent: 'accent',
  accepted: 'positive',
  declined: 'neutral',
  revision_requested: 'warning',
  expired: 'neutral',
  withdrawn: 'neutral',
  withdrawal_pending: 'warning',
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
      <ul className="flex flex-col gap-3">
        {items.map((o) => (
          <li key={o.id}>
            <Card className="p-0">
              <Link
                href={OFFER_PATHS.candidate(o.id)}
                className="flex items-center gap-3 rounded-card p-4 outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
                data-testid="candidate-offer-link"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
                  <Gift aria-hidden="true" className="size-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{o.openingTitle}</span>
                  <span className="block truncate text-callout text-text-2">
                    {o.state === 'sent'
                      ? t('validUntil', { date: formatDate(o.validUntil) })
                      : ts(o.state)}
                  </span>
                </span>
                <Badge tone={tone[o.state as keyof typeof tone] ?? 'neutral'}>{ts(o.state)}</Badge>
                <ChevronRight aria-hidden="true" className="size-4 text-text-3" />
              </Link>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}
