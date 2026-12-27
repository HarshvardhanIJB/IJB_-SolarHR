'use client';

import { Page, Skeleton } from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useExitError } from './shared';

/** The approval inbox knows the pay choice; the screen is the absence case's. */
export function AbsencePayRedirect({ choiceId }: { choiceId: string }) {
  const router = useRouter();
  const errorText = useExitError();
  const query = trpc.offboarding.absence.caseOfPay.useQuery({ choiceId }, { retry: false });
  const caseId = query.data;
  useEffect(() => {
    if (caseId) router.replace(`/staff/people/exits/absence/${caseId}`);
  }, [caseId, router]);
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  return (
    <Page>
      <Skeleton className="h-48 w-full" rounded="card" />
    </Page>
  );
}
