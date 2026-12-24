import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LearningSetupPage } from '../../../../../components/learning/setup';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.setup');
  return { title: t('title') };
}

export default function Page() {
  return <LearningSetupPage />;
}
