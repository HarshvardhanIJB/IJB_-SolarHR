import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ExportsPage } from '../../../../../components/benefits/exports-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('benefits.exports');
  return { title: t('title') };
}

export default function Page() {
  return <ExportsPage />;
}
