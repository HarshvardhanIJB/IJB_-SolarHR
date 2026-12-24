import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ResultsPage } from '../../../../../../../components/engagement/results-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('results.meta') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ResultsPage surveyId={id} />;
}
