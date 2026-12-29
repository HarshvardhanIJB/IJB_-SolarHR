'use client';

import { Badge, Card, CardHeader, EmptyState, Page, PageHeader, Skeleton } from '@solarhr/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { day, money, PersonPicker, Row, useErrorText, useNs } from '../records/shared';
import { AssetsNav } from './nav';
import { LoadError } from '../load-error';

const tone = {
  none: 'warning',
  draft: 'accent',
  pending: 'warning',
  approved: 'positive',
} as const;

export function ClearancesPage() {
  const t = useNs('assets.clearances');
  const router = useRouter();
  const errorText = useErrorText();
  const [search, setSearch] = useState('');
  const query = trpc.assets.clearance.list.useQuery(undefined, { retry: false });
  const options = trpc.assets.options.useQuery(undefined, { retry: false });
  const people = trpc.assets.handover.people.useQuery(
    { q: search },
    { enabled: search.trim().length > 1 && Boolean(options.data?.can.manage), retry: false },
  );

  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} tabs={<AssetsNav inHeader />} />
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {query.isLoading ? (
        <Skeleton className="h-48 w-full" rounded="card" />
      ) : query.isLoadingError ? null : query.data!.length === 0 ? (
        <Card>
          <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <Card>
          <ul>
            {query.data!.map((row) => (
              <Row
                key={row.personId}
                testId="clearance-row"
                actions={
                  <>
                    {row.totalPaise && (
                      <span className="tabular-nums">{money(row.totalPaise)}</span>
                    )}
                    <Badge tone={tone[row.status]}>{t(row.status)}</Badge>
                  </>
                }
              >
                <Link
                  href={`/staff/assets/clearance/${row.personId}`}
                  className="rounded-control text-headline text-accent-ink hover:underline"
                >
                  {row.name}
                </Link>
                <p className="text-callout text-text-2">
                  {[
                    row.department,
                    row.exitDate ? t('exit', { date: day(row.exitDate) }) : null,
                    t('held', { count: row.heldCount }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </Row>
            ))}
          </ul>
        </Card>
      )}
      {options.data?.can.manage && (
        <Card className="mt-6">
          <CardHeader title={t('find')} />
          {people.isError && <LoadError query={people} title={errorText(people.error)} />}
          <PersonPicker
            label={t('find')}
            empty={t('emptyTitle')}
            people={search.trim().length > 1 ? people.data : undefined}
            query={search}
            onQuery={setSearch}
            onPick={(id) => router.push(`/staff/assets/clearance/${id}`)}
          />
        </Card>
      )}
    </Page>
  );
}

/** The approval inbox knows the clearance; the screen is the person's. */
export function ClearanceRequestRedirect({ clearanceId }: { clearanceId: string }) {
  const router = useRouter();
  const errorText = useErrorText();
  const query = trpc.assets.clearance.person.useQuery({ clearanceId }, { retry: false });
  const personId = query.data?.personId;
  useEffect(() => {
    if (personId) router.replace(`/staff/assets/clearance/${personId}`);
  }, [personId, router]);
  return (
    <Page>
      {query.isError ? (
        <LoadError query={query} title={errorText(query.error)} />
      ) : (
        <Skeleton className="h-48 w-full" rounded="card" />
      )}
    </Page>
  );
}
