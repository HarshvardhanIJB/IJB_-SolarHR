import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DayCloseForm } from '../../../../../../components/petty-cash/day-close-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pettyCash.dayForm');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DayCloseForm floatId={id} />;
}
