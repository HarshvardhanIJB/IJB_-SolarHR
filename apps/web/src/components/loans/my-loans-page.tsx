'use client';

import { Button, CollectionPage, EmptyState, Skeleton } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { AskSheet } from './ask-sheet';
import { useLoanError } from './hooks';
import { LoansTable } from './loans-table';

/** The signed-in person's own loans and advances, newest first, and a way to ask for one. */
export function MyLoansPage() {
  const t = useTranslations('loans.me');
  const errorText = useLoanError();
  const list = trpc.loans.mine.useQuery(undefined, { retry: false });
  const [asking, setAsking] = useState(false);
  const ask = (
    <Button
      variant="primary"
      leading={<Plus />}
      onClick={() => setAsking(true)}
      data-testid="ask-loan"
    >
      {t('ask')}
    </Button>
  );
  return (
    <>
      <CollectionPage
        header={{ title: t('title'), subtitle: t('subtitle'), actions: ask }}
        above={list.isError ? <LoadError query={list} title={errorText(list.error)} /> : undefined}
        table={
          list.isLoadingError ? null : list.isLoading ? (
            <Skeleton className="h-48" rounded="card" />
          ) : (
            <LoansTable
              loans={list.data ?? []}
              hrefOf={(id) => `/staff/me/loans/${id}`}
              showPerson={false}
              label={t('title')}
              empty={
                <EmptyState
                  illustration="documents"
                  title={t('emptyTitle')}
                  description={t('emptyText')}
                  action={ask}
                />
              }
            />
          )
        }
      />
      <AskSheet open={asking} onClose={() => setAsking(false)} mode="self" />
    </>
  );
}
