'use client';

import { Banner, Button, Page, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText } from './hooks';

/**
 * Where the approvals inbox lands for a bank file waiting for release: the request names the file,
 * the file names its run, and the release is decided on that run's bank page (never in the inbox).
 */
export function BankFileRedirect({ fileId }: { fileId: string }) {
  const t = useTranslations('payrollOutputs.bank');
  const errorText = useErrorText();
  const router = useRouter();
  const located = trpc.payrollOutputs.bank.locate.useQuery({ fileId }, { retry: false });
  useEffect(() => {
    if (located.data) router.replace(`/staff/payroll/runs/${located.data.runId}/bank`);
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
