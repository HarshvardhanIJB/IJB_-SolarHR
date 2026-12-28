import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SavedReportPage } from '../../../../../../components/reports/builder/saved-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports');
  return { title: t('builder.savedTitle') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SavedReportPage id={id} />;
}
