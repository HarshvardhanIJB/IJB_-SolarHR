import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyIncentivesPage } from '../../../../../components/incentives/my-incentives-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incentives.mine');
  return { title: t('title') };
}

export default function Page() {
  return <MyIncentivesPage />;
}
