'use client';

import { Banner, Button, Page, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText } from './hooks';

/**
 * Where the approvals inbox lands for a challan record waiting for its second person: the request names
 * the record, the record names its obligation, and the record is confirmed on that filing's page
 * (never in the inbox).
 */
export function ChallanRedirect({ challanId }: { challanId: string }) {
  const t = useTranslations('statutory.filing');
  const errorText = useErrorText();
  const router = useRouter();
  const located = trpc.statutory.challan.locate.useQuery({ challanId }, { retry: false });
  useEffect(() => {
    if (located.data) router.replace(`/staff/compliance/filings/${located.data.obligationId}`);
  }, [located.data, router]);
  return (
    <Page>
      {located.isError ? (
        <Banner
          tone="negative"
          title={errorText(located.error)}
          action={
            <Button asChild size="sm">
              <Link href="/staff/approvals">{t('toInbox')}</Link>
            </Button>
          }
        />
      ) : (
        <Skeleton className="h-48" rounded="card" />
      )}
    </Page>
  );
}
