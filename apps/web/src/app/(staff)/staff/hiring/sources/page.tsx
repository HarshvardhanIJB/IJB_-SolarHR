import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SourcesPage } from '../../../../../components/hiring/sources-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.nav');
  return { title: t('sources') };
}

export default function Page() {
  return <SourcesPage />;
}
