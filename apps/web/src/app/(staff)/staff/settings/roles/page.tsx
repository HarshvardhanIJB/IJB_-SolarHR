import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RolesPage } from '../../../../../components/access/roles-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('access.roles');
  return { title: t('title') };
}

export default function Page() {
  return <RolesPage />;
}
