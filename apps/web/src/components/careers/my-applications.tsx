'use client';

import { Badge, Button, EmptyState, Skeleton, formatDate } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { CandidateInterviews } from '../hiring/candidate-interviews';
import { LoadError } from '../load-error';
import { CandidateOffers } from '../offers/candidate-offers';

/** Only an offer waits for the candidate; every other state is the company's to move, so it is quiet. */
const statusTone = {
  received: 'neutral',
  inReview: 'neutral',
  interviewing: 'neutral',
  offer: 'warning',
  selected: 'positive',
  notSelected: 'neutral',
  withdrawn: 'neutral',
  onHold: 'neutral',
} as const;

/** The signed-in candidate's own applications, newest first. Nobody else's. */
export function MyApplications() {
  const t = useTranslations('hiring.careers.mine');
  const tp = useTranslations('pipeline.candidateStatus');
  // The status is the friendly label mapped from the stage kind (data); never the stage name, notes or reasons.
  const list = trpc.pipeline.mine.useQuery(undefined, { retry: false });
  return (
    <section className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-title-1 md:text-display">{t('title')}</h1>
        <p className="text-body text-text-2">{t('lead')}</p>
      </header>
      <CandidateOffers />
      <CandidateInterviews />
      {list.isError && (
        <LoadError query={list} title={t('failed')}>
          {t('failedBody')}
        </LoadError>
      )}
      {list.isLoading && (
        <div className="divide-y divide-border rounded-card border border-border bg-surface">
          {Array.from({ length: 2 }, (_, i) => (
            <div key={i} className="flex flex-col gap-2 p-4 md:p-5">
              <Skeleton className="h-[22px] w-2/3" rounded="xs" />
              <Skeleton className="h-[20px] w-1/2" rounded="xs" />
              <Skeleton className="h-[20px] w-1/3" rounded="xs" />
            </div>
          ))}
        </div>
      )}
      {list.data && list.data.length === 0 && (
        <div className="border-y border-border">
          <EmptyState
            as="h2"
            illustration={false}
            title={t('emptyTitle')}
            description={t('emptyBody')}
            action={
              <Button asChild variant="primary">
                <Link href="/careers">{t('browse')}</Link>
              </Button>
            }
          />
        </div>
      )}
      {list.data && list.data.length > 0 && (
        <ul
          className="divide-y divide-border rounded-card border border-border bg-surface"
          data-testid="my-applications"
        >
          {list.data.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 md:p-5">
              <div className="min-w-0 flex-1 basis-48">
                <h2 className="break-words text-headline">{a.openingTitle}</h2>
                <p className="break-words text-callout text-text-2">{a.department}</p>
                <p className="num text-callout text-text-2">
                  {a.number} · {t('sent', { date: formatDate(a.submittedAt) })}
                </p>
              </div>
              <Badge tone={statusTone[a.statusKey as keyof typeof statusTone] ?? 'neutral'}>
                {tp(a.statusKey as 'received')}
              </Badge>
              {a.open && a.slug && (
                <Button asChild size="sm">
                  <Link href={`/careers/${a.slug}`}>{t('view')}</Link>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
