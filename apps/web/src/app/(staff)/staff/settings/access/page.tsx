import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AccessPage } from '../../../../../components/access/access-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('access.list');
  return { title: t('title') };
}

export default function Page() {
  return <AccessPage />;
}
