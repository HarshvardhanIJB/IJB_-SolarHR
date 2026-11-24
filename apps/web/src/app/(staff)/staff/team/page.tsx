import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TeamPage } from '../../../../components/home/team-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('home.meta');
  return { title: t('team') };
}

export default function Page() {
  return <TeamPage />;
}
