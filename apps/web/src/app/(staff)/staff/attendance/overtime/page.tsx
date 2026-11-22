import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { OvertimePage } from '../../../../../components/period-close/overtime-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('periodClose.overtime');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <OvertimePage />
    </Suspense>
  );
}
