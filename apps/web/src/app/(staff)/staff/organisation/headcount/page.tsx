import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HeadcountPage } from '../../../../../components/org-chart/headcount-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('headcount') };
}

export default function Page() {
  return <HeadcountPage />;
}
