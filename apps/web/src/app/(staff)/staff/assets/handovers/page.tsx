import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HandoversPage } from '../../../../../components/assets/handovers-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('handovers') };
}

export default function Page() {
  return <HandoversPage />;
}
