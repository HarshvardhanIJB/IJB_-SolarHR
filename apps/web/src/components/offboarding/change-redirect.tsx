'use client';

import { Banner, Page, Skeleton } from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { trpc } from '../../trpc/client';
import { useExitError } from './shared';

/** The approval inbox knows the change request; the screen is the exit case's. */
export function ExitChangeRedirect({ changeId }: { changeId: string }) {
  const router = useRouter();
  const errorText = useExitError();
  const query = trpc.offboarding.change.caseOf.useQuery({ changeId }, { retry: false });
  const caseId = query.data?.caseId;
  useEffect(() => {
    if (caseId) router.replace(`/staff/people/exits/${caseId}`);
  }, [caseId, router]);
  return (
    <Page>
      {query.isError ? (
        <Banner tone="negative" title={errorText(query.error)} />
      ) : (
        <Skeleton className="h-48 w-full" rounded="card" />
      )}
    </Page>
  );
}
