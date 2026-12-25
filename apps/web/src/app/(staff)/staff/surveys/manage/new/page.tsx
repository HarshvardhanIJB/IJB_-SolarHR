import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SurveyRecordPage } from '../../../../../../components/engagement/survey-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('manage.meta') };
}

export default function Page() {
  return <SurveyRecordPage surveyId={null} />;
}
