import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CycleRecord } from '../../../../../../components/performance/cycles/cycle-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceCycles.record');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CycleRecord cycleId={id} />;
}
