import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { IncrementsPage } from '../../../../../components/compensation/increments-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.increments');
  return { title: t('title') };
}

export default function Page() {
  return <IncrementsPage />;
}
