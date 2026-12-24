import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TrainingSetupPage } from '../../../../../../../components/learning/setup-training';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.setup');
  return { title: t('contentTitle') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TrainingSetupPage trainingId={id} />;
}
