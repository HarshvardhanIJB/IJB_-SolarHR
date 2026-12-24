import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TrendPage } from '../../../../../../components/engagement/trend-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('trend.meta') };
}

export default function Page() {
  return <TrendPage />;
}
