import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { PayslipScreen } from '../../../../../components/showcase/screens/payslip';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('payslip') };
}

export default function Page() {
  return (
    <Suspense>
      <PayslipScreen />
    </Suspense>
  );
}
