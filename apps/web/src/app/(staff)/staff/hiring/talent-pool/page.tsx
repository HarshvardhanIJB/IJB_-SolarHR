import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TalentPoolPage } from '../../../../../components/hiring/talent-pool-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pipeline.nav');
  return { title: t('pool') };
}

export default function Page() {
  return <TalentPoolPage />;
}
