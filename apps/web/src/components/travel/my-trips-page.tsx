'use client';

import { Button, EmptyState, Page, PageHeader, SkeletonTable } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText } from './hooks';
import { OwnTrips } from './status';
import { TripsTable } from './trips-table';

/** The signed-in person's own trips, newest first. */
export function MyTripsPage() {
  const t = useTranslations('travel.me');
  const errorText = useErrorText();
  const list = trpc.travel.trips.mine.useQuery(undefined, { retry: false });
  return (
    <Page register="personal">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Button asChild variant="primary" leading={<Plus />}>
            <Link href="/staff/me/trips/new" data-testid="new-trip">
              {t('newTrip')}
            </Link>
          </Button>
        }
      />
      {list.isError && (
        <div className="mb-6">
          <LoadError query={list} title={errorText(list.error)} />
        </div>
      )}
      {list.isLoadingError ? null : list.isLoading ? (
        <SkeletonTable rows={4} />
      ) : (
        <OwnTrips.Provider value={true}>
          <TripsTable
            trips={list.data?.trips ?? []}
            hrefOf={(id) => `/staff/me/trips/${id}`}
            showPerson={false}
            label={t('title')}
            empty={
              <EmptyState
                illustration="documents"
                title={t('emptyTitle')}
                description={t('emptyText')}
                action={
                  <Button asChild leading={<Plus />}>
                    <Link href="/staff/me/trips/new">{t('newTrip')}</Link>
                  </Button>
                }
              />
            }
          />
        </OwnTrips.Provider>
      )}
    </Page>
  );
}
