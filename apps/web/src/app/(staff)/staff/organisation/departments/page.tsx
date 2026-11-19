import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DepartmentsPage } from '../../../../../components/org/master-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('departments') };
}

export default function Page() {
  return <DepartmentsPage />;
}
