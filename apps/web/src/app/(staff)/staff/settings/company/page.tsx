import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EntitiesPage } from '../../../../../components/company/entities-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('company.nav');
  return { title: t('entities') };
}

export default function Page() {
  return <EntitiesPage />;
}
