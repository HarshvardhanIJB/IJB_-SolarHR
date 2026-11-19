import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HeadcountSeats } from '../../../../../../components/org-chart/headcount-seats';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('headcount') };
}

export default function Page() {
  return <HeadcountSeats />;
}
