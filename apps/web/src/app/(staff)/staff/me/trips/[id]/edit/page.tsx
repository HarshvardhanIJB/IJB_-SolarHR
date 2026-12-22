import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TripWizard } from '../../../../../../../components/travel/trip-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('travel.wizard');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TripWizard tripId={id} />;
}
