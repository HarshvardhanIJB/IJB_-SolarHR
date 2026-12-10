'use client';

import { Button, CollectionPage, EmptyState, Skeleton } from '@solarhr/ui';
import { Plus, Siren } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { ClaimsTable } from './claims-table';
import { useErrorText, useExpenseAccess } from './hooks';
import { LoadError } from '../load-error';

/** The signed-in person's own claims (and the emergency claims they raised for others), newest first. */
export function MyClaimsPage() {
  const t = useTranslations('expenses.me');
  const errorText = useErrorText();
  const access = useExpenseAccess();
  const list = trpc.expenses.claims.mine.useQuery(undefined, { retry: false });
  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: t('subtitle'),
        actions: (
          <>
            {access.raise && (
              <Button asChild leading={<Siren />}>
                <Link href="/staff/me/claims/new?kind=emergency">{t('emergency')}</Link>
              </Button>
            )}
            <Button asChild variant="primary" leading={<Plus />}>
              <Link href="/staff/me/claims/new" data-testid="new-claim">
                {t('newClaim')}
              </Link>
            </Button>
          </>
        ),
      }}
      above={list.isError ? <LoadError query={list} title={errorText(list.error)} /> : undefined}
      table={
        list.isLoadingError ? null : list.isLoading ? (
          <Skeleton className="h-48" rounded="card" />
        ) : (
          <ClaimsTable
            claims={list.data?.claims ?? []}
            hrefOf={(id) => `/staff/me/claims/${id}`}
            showPerson={false}
            label={t('title')}
            empty={
              <EmptyState
                illustration="documents"
                title={t('emptyTitle')}
                description={t('emptyText')}
                action={
                  <Button asChild variant="primary" leading={<Plus />}>
                    <Link href="/staff/me/claims/new">{t('newClaim')}</Link>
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
