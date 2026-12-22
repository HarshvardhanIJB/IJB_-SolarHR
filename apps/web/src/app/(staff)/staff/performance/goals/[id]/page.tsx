import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GoalRecord } from '../../../../../../components/performance/goals/goal-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceGoals.record');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <GoalRecord goalId={id} />;
}
