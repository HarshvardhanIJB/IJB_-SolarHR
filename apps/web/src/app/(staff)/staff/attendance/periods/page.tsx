import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { PeriodsPage } from '../../../../../components/period-close/periods-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('periodClose.periods');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <PeriodsPage />
    </Suspense>
  );
}
