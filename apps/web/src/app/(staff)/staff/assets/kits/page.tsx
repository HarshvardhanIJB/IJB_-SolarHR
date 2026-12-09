import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { KitsPage } from '../../../../../components/assets/kits-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('kits') };
}

export default function Page() {
  return <KitsPage />;
}
