import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyLearningPage } from '../../../../components/learning/my-learning';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.mine');
  return { title: t('title') };
}

export default function Page() {
  return <MyLearningPage />;
}
