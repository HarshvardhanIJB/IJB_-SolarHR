import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GoalsPage } from '../../../../../components/performance/goals/goals-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceGoals.page');
  return { title: t('title') };
}

export default function Page() {
  return <GoalsPage />;
}
