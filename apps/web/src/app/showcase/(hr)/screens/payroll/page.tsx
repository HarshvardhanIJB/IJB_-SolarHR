import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { PayrollScreen } from '../../../../../components/showcase/screens/payroll';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('payroll') };
}

export default function Page() {
  return (
    <Suspense>
      <PayrollScreen />
    </Suspense>
  );
}
