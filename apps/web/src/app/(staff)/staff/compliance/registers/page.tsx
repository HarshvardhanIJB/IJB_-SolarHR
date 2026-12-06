import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { RegistersPage } from '../../../../../components/statutory/registers-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('statutory.registers');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <RegistersPage />
    </Suspense>
  );
}
