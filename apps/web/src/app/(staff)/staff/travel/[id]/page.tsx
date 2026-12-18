import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TripRecord } from '../../../../../components/travel/trip-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('travel.record');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TripRecord tripId={id} base="staff" />;
}
