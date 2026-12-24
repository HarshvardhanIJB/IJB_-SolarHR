import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { AnalyticsOverview } from '../../../../../components/hiring-analytics/overview';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('analytics');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <AnalyticsOverview />
    </Suspense>
  );
}
