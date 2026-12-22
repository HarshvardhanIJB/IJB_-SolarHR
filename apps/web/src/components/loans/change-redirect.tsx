'use client';

import { Page, Skeleton } from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';

/**
 * Where the approvals inbox lands for a pause, early closure or write-off: the request names the
 * change, the change names its loan, and it is decided on that loan's Record.
 */
export function LoanChangeRedirect({ changeId }: { changeId: string }) {
  const router = useRouter();
  const located = trpc.loans.locate.useQuery({ changeId }, { retry: false });
  useEffect(() => {
    if (located.data) router.replace(`/staff/loans/${located.data.loanId}`);
  }, [located.data, router]);
  return (
    <Page>
      {located.isLoadingError ? (
        <LoadError query={located} />
      ) : (
        <Skeleton className="h-48" rounded="card" />
      )}
    </Page>
  );
}
