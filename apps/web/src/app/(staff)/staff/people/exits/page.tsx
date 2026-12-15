import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ExitsPage } from '../../../../../components/offboarding/exits-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offboarding.meta');
  return { title: t('list') };
}

export default function Page() {
  return <ExitsPage />;
}
