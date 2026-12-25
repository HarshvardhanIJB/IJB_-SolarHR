import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyBenefitsPage } from '../../../../../components/benefits/my-benefits-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('benefits.mine');
  return { title: t('title') };
}

export default function Page() {
  return <MyBenefitsPage />;
}
