import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TeamTripsPage } from '../../../../components/travel/team-trips-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('travel.team');
  return { title: t('title') };
}

export default function Page() {
  return <TeamTripsPage />;
}
