import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ReportsIndexPage } from '../../../../components/reports/index-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports');
  return { title: t('title') };
}

export default function Page() {
  return <ReportsIndexPage />;
}
