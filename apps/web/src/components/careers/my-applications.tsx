'use client';

import { Badge, Button, Card, EmptyState, Skeleton, formatDate } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { CandidateInterviews } from '../hiring/candidate-interviews';
import { LoadError } from '../load-error';
import { CandidateOffers } from '../offers/candidate-offers';

const statusTone = {
  received: 'positive',
  inReview: 'accent',
  interviewing: 'accent',
  offer: 'warning',
  selected: 'positive',
  notSelected: 'neutral',
  withdrawn: 'neutral',
  onHold: 'warning',
} as const;

/** The signed-in candidate's own applications, newest first. Nobody else's. */
export function MyApplications() {
  const t = useTranslations('hiring.careers.mine');
  const tp = useTranslations('pipeline.candidateStatus');
  // The status is the friendly label mapped from the stage kind (data); never the stage name, notes or reasons.
  const list = trpc.pipeline.mine.useQuery(undefined, { retry: false });
  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-title-1 md:text-display">{t('title')}</h1>
        <p className="text-headline font-normal text-text-2">{t('lead')}</p>
      </header>
      <CandidateOffers />
      <CandidateInterviews />
      {list.isError && (
        <LoadError query={list} title={t('failed')}>
          {t('failedBody')}
        </LoadError>
      )}
      {list.isLoading && (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 2 }, (_, i) => (
            <Skeleton key={i} className="h-24" rounded="card" />
          ))}
        </div>
      )}
      {list.data && list.data.length === 0 && (
        <Card>
          <EmptyState
            illustration="inbox"
            title={t('emptyTitle')}
            description={t('emptyBody')}
            action={
              <Button asChild variant="primary">
                <Link href="/careers">{t('browse')}</Link>
              </Button>
            }
          />
        </Card>
      )}
      {list.data && list.data.length > 0 && (
        <ul className="flex flex-col gap-3" data-testid="my-applications">
          {list.data.map((a) => (
            <li key={a.id}>
              <Card className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block truncate text-headline">{a.openingTitle}</span>
                  <span className="block truncate text-callout text-text-2">{a.department}</span>
                  <span className="num block text-callout text-text-2">
                    {a.number} · {t('sent', { date: formatDate(a.submittedAt) })}
                  </span>
                </span>
                <Badge tone={statusTone[a.statusKey as keyof typeof statusTone] ?? 'neutral'}>
                  {tp(a.statusKey as 'received')}
                </Badge>
                {a.open && a.slug && (
                  <Button asChild size="sm">
                    <Link href={`/careers/${a.slug}`}>{t('view')}</Link>
                  </Button>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
