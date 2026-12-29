'use client';

import {
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  SegmentedControl,
  Skeleton,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import { Row, SectionLinks, useNs } from '../records/shared';
import { day, deadlineTone, stageTone, useExitError } from './shared';

/** Exit cases in the reader's scope: where each stands, its last day, settlement and clearance. */
export function ExitsPage() {
  const t = useNs('offboarding.list');
  const tr = useNs('offboarding.reason');
  const ts = useNs('offboarding.stage');
  const td = useNs('offboarding.deadline');
  const errorText = useExitError();
  const [show, setShow] = useState<'open' | 'all'>('open');
  const query = trpc.offboarding.list.useQuery({ show }, { retry: false });
  // Whether there is a queue for this reader is their permission, not whether it loaded.
  const { can } = useCan();
  const clears = (['it', 'admin', 'finance', 'hr'] as const).some((d) =>
    can(`offboarding.clearance.${d}`),
  );
  const absences = can('offboarding.absence.read');

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          query.data?.can.raise && (
            <Button asChild variant="primary" leading={<Plus aria-hidden="true" />}>
              <Link href="/staff/people/exits/new">{t('raise')}</Link>
            </Button>
          )
        }
        tabs={
          clears || absences ? (
            <SectionLinks
              inHeader
              label={t('sections')}
              items={[
                { href: '/staff/people/exits', label: t('cases'), exact: true },
                ...(clears ? [{ href: '/staff/people/exits/clearance', label: t('queue') }] : []),
                ...(absences
                  ? [{ href: '/staff/people/exits/absence', label: t('absences') }]
                  : []),
              ]}
            />
          ) : undefined
        }
      />
      <div className="mb-4">
        <SegmentedControl
          aria-label={t('show')}
          value={show}
          onValueChange={setShow}
          options={[
            { value: 'open', label: t('open') },
            { value: 'all', label: t('all') },
          ]}
        />
      </div>
      {query.isError && <LoadError query={query} title={errorText(query.error)} />}
      {query.isLoading ? (
        <Skeleton className="h-48 w-full" rounded="card" />
      ) : query.isLoadingError ? null : query.data!.rows.length === 0 ? (
        <Card>
          <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <Card>
          <ul>
            {query.data!.rows.map((row) => (
              <Row
                key={row.id}
                testId="exit-row"
                actions={
                  <>
                    {row.settlement && (
                      <Badge tone={deadlineTone[row.settlement.deadline]}>
                        {td(row.settlement.deadline)}
                      </Badge>
                    )}
                    {row.clearancePending !== null && row.clearancePending > 0 && (
                      <Badge tone="warning">
                        {t('pendingItems', { count: row.clearancePending })}
                      </Badge>
                    )}
                    <Badge tone={stageTone[row.stage as keyof typeof stageTone]}>
                      {ts(row.stage)}
                    </Badge>
                  </>
                }
              >
                <Link
                  href={`/staff/people/exits/${row.id}`}
                  className="rounded-control text-headline text-accent-ink hover:underline"
                >
                  {row.personName}
                </Link>
                <p className="text-callout text-text-2">
                  {[row.title, row.department, row.reason ? tr(row.reason) : null]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="text-callout">{t('lastDay', { date: day(row.lastDay) })}</p>
              </Row>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
