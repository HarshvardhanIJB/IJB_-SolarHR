import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DesignationsPage } from '../../../../../components/org/master-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('designations') };
}

export default function Page() {
  return <DesignationsPage />;
}
