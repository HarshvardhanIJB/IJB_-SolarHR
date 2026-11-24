import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { LayoutsPage } from '../../../../../../components/payroll-outputs/layouts-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.layouts');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <LayoutsPage />
    </Suspense>
  );
}
