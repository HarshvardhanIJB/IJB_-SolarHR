import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TypesPage } from '../../../../../components/leave/types-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.types');
  return { title: t('title') };
}

export default function Page() {
  return <TypesPage />;
}
