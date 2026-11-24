import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { LedgerPage } from '../../../../../../components/payroll-outputs/ledger-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.ledgers');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <LedgerPage />
    </Suspense>
  );
}
