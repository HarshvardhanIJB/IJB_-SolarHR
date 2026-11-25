'use client';

import { Banner, CollectionPage, EmptyState, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { ClaimsTable } from './claims-table';
import { useErrorText } from './hooks';

/** Every claim the signed-in person may read (their team's, or everyone's), with status and where it waits. */
export function ClaimsPage() {
  const t = useTranslations('expenses.claims');
  const errorText = useErrorText();
  const list = trpc.expenses.claims.list.useQuery(undefined, { retry: false });
  return (
    <CollectionPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      above={list.isError ? <Banner tone="negative" title={errorText(list.error)} /> : undefined}
      table={
        list.isLoading ? (
          <Skeleton className="h-48" rounded="card" />
        ) : (
          <ClaimsTable
            claims={list.data?.claims ?? []}
            hrefOf={(id) => `/staff/expenses/claims/${id}`}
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
