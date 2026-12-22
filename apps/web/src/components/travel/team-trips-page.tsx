'use client';

import { CollectionPage, EmptyState, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText } from './hooks';
import { TripsTable } from './trips-table';

/** Trips in the caller's scope: a manager's team, or the whole company for HR and finance. */
export function TeamTripsPage() {
  const t = useTranslations('travel.team');
  const errorText = useErrorText();
  const list = trpc.travel.trips.list.useQuery(undefined, { retry: false });
  return (
    <CollectionPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      above={list.isError ? <LoadError query={list} title={errorText(list.error)} /> : undefined}
      table={
        list.isLoadingError ? null : list.isLoading ? (
          <Skeleton className="h-48" rounded="card" />
        ) : (
          <TripsTable
            trips={list.data?.trips ?? []}
            hrefOf={(id) => `/staff/travel/${id}`}
            showPerson
            label={t('title')}
            empty={
              <EmptyState
                illustration="documents"
                title={t('emptyTitle')}
                description={t('emptyText')}
              />
            }
          />
        )
      }
    />
  );
}
