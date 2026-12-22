import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyTripsPage } from '../../../../../components/travel/my-trips-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('travel.me');
  return { title: t('title') };
}

export default function Page() {
  return <MyTripsPage />;
}
