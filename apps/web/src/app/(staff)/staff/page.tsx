import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HomePage } from '../../../components/home/home-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('home.meta');
  return { title: t('home') };
}

/** The home (My space): what needs the signed-in person today. */
export default function StaffHome() {
  return <HomePage />;
}
