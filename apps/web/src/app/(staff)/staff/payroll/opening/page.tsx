import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OpeningPayPage } from '../../../../../components/opening-pay/list-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('openingPay.list');
  return { title: t('title') };
}

export default function Page() {
  return <OpeningPayPage />;
}
