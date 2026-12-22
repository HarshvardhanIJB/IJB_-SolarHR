'use client';

import { Button, CollectionPage, EmptyState, Skeleton } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText } from './hooks';
import { TripsTable } from './trips-table';

/** The signed-in person's own trips, newest first. */
export function MyTripsPage() {
  const t = useTranslations('travel.me');
  const errorText = useErrorText();
  const list = trpc.travel.trips.mine.useQuery(undefined, { retry: false });
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        actions: (
          <Button asChild variant="primary" leading={<Plus />}>
            <Link href="/staff/me/trips/new" data-testid="new-trip">
              {t('newTrip')}
            </Link>
          </Button>
        ),
      }}
      above={list.isError ? <LoadError query={list} title={errorText(list.error)} /> : undefined}
      table={
        list.isLoadingError ? null : list.isLoading ? (
          <Skeleton className="h-48" rounded="card" />
        ) : (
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
                  <Button asChild variant="primary" leading={<Plus />}>
                    <Link href="/staff/me/trips/new">{t('newTrip')}</Link>
                  </Button>
                }
              />
            }
          />
        )
      }
    />
  );
}
