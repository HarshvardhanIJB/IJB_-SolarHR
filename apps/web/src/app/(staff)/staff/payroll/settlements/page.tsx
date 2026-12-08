import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SettlementsPage } from '../../../../../components/settlements/settlements-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settlements.list');
  return { title: t('title') };
}

export default function Page() {
  return <SettlementsPage />;
}
