import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SurveysPage } from '../../../../components/engagement/surveys-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('surveys.meta') };
}

export default function Page() {
  return <SurveysPage />;
}
