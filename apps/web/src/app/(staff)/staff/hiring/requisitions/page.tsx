import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RequisitionsPage } from '../../../../../components/hiring/requisitions-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.nav');
  return { title: t('requisitions') };
}

export default function Page() {
  return <RequisitionsPage />;
}
