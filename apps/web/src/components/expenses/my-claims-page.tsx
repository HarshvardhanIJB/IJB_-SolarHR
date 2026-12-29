'use client';

import { Button, EmptyState, Page, PageHeader, SkeletonTable } from '@solarhr/ui';
import { Plus, Siren } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { ClaimsTable } from './claims-table';
import { useErrorText, useExpenseAccess } from './hooks';
import { LoadError } from '../load-error';
import { OwnClaims } from './status';

/** The signed-in person's own claims (and the emergency claims they raised for others), newest first. */
export function MyClaimsPage() {
  const t = useTranslations('expenses.me');
  const errorText = useErrorText();
  const access = useExpenseAccess();
  const list = trpc.expenses.claims.mine.useQuery(undefined, { retry: false });
  return (
    <Page register="personal">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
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
        <OwnClaims.Provider value={true}>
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
                  <Button asChild leading={<Plus />}>
                    <Link href="/staff/me/claims/new">{t('newClaim')}</Link>
                  </Button>
                }
              />
            }
          />
        </OwnClaims.Provider>
      )}
    </Page>
  );
}
