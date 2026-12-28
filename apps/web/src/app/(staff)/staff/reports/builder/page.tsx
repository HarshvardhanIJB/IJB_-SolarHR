import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { BuilderPage } from '../../../../../components/reports/builder/builder-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports');
  return { title: t('builder.newTitle') };
}

export default function Page() {
  return (
    <Suspense>
      <BuilderPage />
    </Suspense>
  );
}
