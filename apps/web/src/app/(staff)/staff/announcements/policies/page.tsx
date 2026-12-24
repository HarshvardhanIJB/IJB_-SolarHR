import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PolicySignoffsPage } from '../../../../../components/engagement/policies-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('policies.meta') };
}

export default function Page() {
  return <PolicySignoffsPage />;
}
