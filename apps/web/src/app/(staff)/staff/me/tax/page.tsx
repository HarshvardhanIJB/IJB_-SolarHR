import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyTaxPage } from '../../../../../components/tax-declarations/my-tax-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('taxDeclarations.mine');
  return { title: t('title') };
}

export default function Page() {
  return <MyTaxPage />;
}
