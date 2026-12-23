'use client';

import { Badge, Banner, Button, Card, EmptyState, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { LoadError } from '../load-error';
import { minutesText, type CaseRow } from './hooks';

type Reading = CaseRow['firstResponse'];

const STATUS_TONE = {
  open: 'accent',
  waiting_employee: 'warning',
  resolved: 'positive',
  closed: 'neutral',
} as const;

export function StatusBadge({ status }: { status: CaseRow['status'] }) {
  const t = useTranslations('helpdesk.status');
  return <Badge tone={STATUS_TONE[status]}>{t(status)}</Badge>;
}

export function PriorityBadge({ priority }: { priority: CaseRow['priority'] }) {
  const t = useTranslations('helpdesk.priority');
  return (
    <Badge tone={priority === 'urgent' || priority === 'high' ? 'warning' : 'neutral'} icon={false}>
      {t(priority)}
    </Badge>
  );
}

/** One target in words: met, running (time left), at risk or past (by how much). */
export function TargetText({ label, reading }: { label: string; reading: Reading }) {
  const t = useTranslations('helpdesk.target');
  if (!reading) return null;
  const text =
    reading.state === 'met'
      ? t('met', { time: minutesText(reading.minutes) })
      : reading.state === 'breached'
        ? reading.minutes < 0
          ? t('past', { time: minutesText(reading.minutes) })
          : t('metLate', { time: minutesText(reading.minutes) })
        : reading.state === 'at_risk'
          ? t('atRisk', { time: minutesText(reading.minutes) })
          : t('left', { time: minutesText(reading.minutes) });
  return (
    <span className="text-callout text-text-2" data-state={reading.state} data-testid="target-text">
      {label}: {text}
    </span>
  );
}

/** A case as a row: subject, who and what, status, and the targets in words. */
export function CaseListItem({ row, showRequester }: { row: CaseRow; showRequester: boolean }) {
  const t = useTranslations('helpdesk.cases');
  return (
    <li>
      <Link
        href={`/staff/help/${row.id}`}
        className="block rounded-card focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
        data-testid="case-row"
        data-reference={row.reference}
      >
        <Card interactive className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words text-body font-medium text-text">
              {row.subject}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <StatusBadge status={row.status} />
              <PriorityBadge priority={row.priority} />
              {row.breaching && (
                <span data-testid="case-breaching">
                  <Badge tone="negative">{t('breaching')}</Badge>
                </span>
              )}
            </span>
          </div>
          <p className="text-callout text-text-2">
            {row.reference} · {row.categoryName}
            {showRequester ? ` · ${row.requesterName}` : ''}
            {row.ownerName ? ` · ${t('ownedBy', { name: row.ownerName })}` : ` · ${t('noOwner')}`}
          </p>
          {row.status !== 'resolved' && row.status !== 'closed' && (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <TargetText label={t('firstReply')} reading={row.firstResponse} />
              <TargetText label={t('resolution')} reading={row.resolution} />
            </div>
          )}
        </Card>
      </Link>
    </li>
  );
}

/** A list that loads, fails, is empty or is full: a failure is never read as "nothing here". */
export function ListState<T>({
  query,
  errorTitle,
  empty,
  children,
}: {
  query: {
    data: T[] | undefined;
    isLoading: boolean;
    isError: boolean;
    refetch: () => unknown;
    error?: unknown;
  };
  errorTitle: ReactNode;
  empty: { title: string; description: string; action?: ReactNode };
  children: (rows: T[]) => ReactNode;
}) {
  if (query.isError && !query.data) return <LoadError query={query} title={errorTitle} />;
  if (query.isLoading || !query.data) {
    return (
      <div role="status" aria-busy="true" className="flex flex-col gap-3">
        <Skeleton className="h-20" rounded="card" />
        <Skeleton className="h-20" rounded="card" />
        <Skeleton className="h-20" rounded="card" />
      </div>
    );
  }
  if (query.data.length === 0) {
    return (
      <EmptyState
        illustration="inbox"
        title={empty.title}
        description={empty.description}
        action={empty.action}
      />
    );
  }
  return <>{children(query.data)}</>;
}

export function ErrorBanner({ text, testId }: { text: string; testId: string }) {
  return (
    <div data-testid={testId}>
      <Banner tone="negative" title={text} />
    </div>
  );
}

export function LinkButton({
  href,
  children,
  variant = 'secondary',
  testId,
}: {
  href: string;
  children: ReactNode;
  variant?: 'primary' | 'secondary';
  testId?: string;
}) {
  return (
    <Button variant={variant} asChild>
      <Link href={href} data-testid={testId}>
        {children}
      </Link>
    </Button>
  );
}
