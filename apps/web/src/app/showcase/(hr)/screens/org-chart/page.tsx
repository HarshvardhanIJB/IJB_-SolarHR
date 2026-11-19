import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { OrgChartScreen } from '../../../../../components/showcase/screens/org-chart';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('org-chart') };
}

export default function Page() {
  return (
    <Suspense>
      <OrgChartScreen />
    </Suspense>
  );
}
