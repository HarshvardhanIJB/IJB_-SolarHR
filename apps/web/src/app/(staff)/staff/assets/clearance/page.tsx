import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClearancesPage } from '../../../../../components/assets/clearances-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('clearances') };
}

export default function Page() {
  return <ClearancesPage />;
}
