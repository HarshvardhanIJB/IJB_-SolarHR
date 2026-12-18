'use client';

import { Button, CollectionPage, EmptyState, Skeleton } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { AskSheet } from './ask-sheet';
import { useLoanAccess, useLoanError } from './hooks';
import { LoansTable } from './loans-table';

/** Every loan and advance the signed-in person may read (HR and payroll: everyone's), with what is owed. */
export function LoansPage() {
  const t = useTranslations('loans.page');
  const errorText = useLoanError();
  const access = useLoanAccess();
  const list = trpc.loans.list.useQuery(undefined, { retry: false });
  const [asking, setAsking] = useState(false);
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.raise ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setAsking(true)}
              data-testid="ask-loan"
            >
              {t('ask')}
            </Button>
          ) : undefined,
        }}
        above={list.isError ? <LoadError query={list} title={errorText(list.error)} /> : undefined}
        table={
          list.isLoadingError ? null : list.isLoading ? (
            <Skeleton className="h-48" rounded="card" />
          ) : (
            <LoansTable
              loans={list.data ?? []}
              hrefOf={(id) => `/staff/loans/${id}`}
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
      {access.raise && <AskSheet open={asking} onClose={() => setAsking(false)} mode="raise" />}
    </>
  );
}
