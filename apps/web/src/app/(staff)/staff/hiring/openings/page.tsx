import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OpeningsPage } from '../../../../../components/hiring/openings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.nav');
  return { title: t('openings') };
}

export default function Page() {
  return <OpeningsPage />;
}
