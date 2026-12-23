import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CategoriesPage } from '../../../../../components/helpdesk/settings-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.settings');
  return { title: t('title') };
}

export default function Page() {
  return <CategoriesPage />;
}
