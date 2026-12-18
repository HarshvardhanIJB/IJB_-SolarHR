import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GoalChangePage } from '../../../../../../../components/performance/goals/goal-change-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceGoals.change');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <GoalChangePage changeId={id} />;
}
