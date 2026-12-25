import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BringPage } from '../../../../../../components/opening-pay/bring-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('openingPay.bring');
  return { title: t('title') };
}

export default function Page() {
  return <BringPage />;
}
