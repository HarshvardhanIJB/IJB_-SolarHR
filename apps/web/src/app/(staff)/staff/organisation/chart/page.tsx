import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ChartPage } from '../../../../../components/org-chart/chart-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('chart') };
}

export default function Page() {
  return <ChartPage />;
}
