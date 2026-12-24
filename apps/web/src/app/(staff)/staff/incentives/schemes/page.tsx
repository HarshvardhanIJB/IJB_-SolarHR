import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SchemesPage } from '../../../../../components/incentives/schemes-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incentives.schemes');
  return { title: t('title') };
}

export default function Page() {
  return <SchemesPage />;
}
