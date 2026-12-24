import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AwardsPage } from '../../../../../components/engagement/awards-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('awards.meta') };
}

export default function Page() {
  return <AwardsPage />;
}
