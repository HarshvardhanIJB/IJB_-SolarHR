import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OffersPage } from '../../../../../components/offers/offers-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offers.list');
  return { title: t('title') };
}

export default function Page() {
  return <OffersPage />;
}
