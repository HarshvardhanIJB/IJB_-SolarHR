import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AnswerPage } from '../../../../../components/engagement/answer-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('answer.meta') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AnswerPage surveyId={id} />;
}
