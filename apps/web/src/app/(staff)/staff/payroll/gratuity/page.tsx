import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GratuityPage } from '../../../../../components/settlements/gratuity-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settlements.gratuity');
  return { title: t('title') };
}

export default function Page() {
  return <GratuityPage />;
}
