import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { DashboardPattern } from '../../../../../components/showcase/patterns/dashboard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.dashboard');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <DashboardPattern />
    </Suspense>
  );
}
