import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CelebrationsPage } from '../../../../../components/records/celebrations-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('records.meta');
  return { title: t('celebrations') };
}

export default function Page() {
  return <CelebrationsPage />;
}
