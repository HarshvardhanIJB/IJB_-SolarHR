'use client';

import { Badge, Card, EmptyState, Page, PageHeader, SegmentedControl, Skeleton } from '@solarhr/ui';
import { CalendarDays } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  clock,
  INTERVIEW_PATHS,
  ModeBadge,
  shortDate,
  StatusBadge,
  useCan,
} from './interviews-hooks';
import { HiringSectionNav } from './section-nav';
import { LoadError } from '../load-error';

type When = 'upcoming' | 'past';

/** Hiring → My interviews: the interviews the signed-in person sits on, and whether their scorecard is in. */
export function MyInterviewsPage() {
  const t = useTranslations('interviews.mine');
  const { can } = useCan();
  const [when, setWhen] = useState<When>('upcoming');
  const list = trpc.interviews.mine.list.useQuery(
    { when },
    { retry: false, placeholderData: (prev) => prev },
  );
  const items = list.data?.items ?? [];
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={can('recruitment.interview.read') ? <HiringSectionNav inHeader /> : undefined}
      />
      <div className="mb-4">
        <SegmentedControl
          aria-label={t('when')}
          value={when}
          onValueChange={setWhen}
          options={[
            { value: 'upcoming', label: t('upcoming') },
            { value: 'past', label: t('past') },
          ]}
        />
      </div>
      {list.isLoadingError ? (
        <LoadError query={list} />
      ) : list.isLoading ? (
        <Skeleton className="h-40" rounded="card" />
      ) : items.length === 0 ? (
        <Card>
          <EmptyState
            illustration="calendar"
            title={t(`empty.${when}.title`)}
            description={t(`empty.${when}.body`)}
          />
        </Card>
      ) : (
        <ul
          className="divide-y divide-border rounded-card border border-border bg-surface"
          data-testid="my-interviews"
        >
          {items.map((i) => (
            <li key={i.id}>
              <Link
                href={INTERVIEW_PATHS.workspace(i.id)}
                className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 rounded-control px-4 py-2.5 transition-colors hover:bg-row-hover focus-visible:-outline-offset-2"
              >
                <span className="flex w-32 shrink-0 items-center gap-2 text-callout text-text-2 num">
                  <CalendarDays aria-hidden="true" className="size-4" />
                  <span>
                    {shortDate(i.localDate)}
                    <br />
                    {clock(i.localTime)}
                  </span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{i.candidateName}</span>
                  <span className="block truncate text-callout text-text-2">
                    {i.openingTitle} · {i.roundName}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <ModeBadge mode={i.mode} />
                  {i.status !== 'scheduled' && <StatusBadge status={i.status} />}
                  <Badge
                    tone={
                      i.mine === 'submitted'
                        ? 'positive'
                        : i.mine === 'draft'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {t(`scorecard.${i.mine}`)}
                  </Badge>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
