import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ComponentsPage } from '../../../../../components/compensation/components-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.components');
  return { title: t('title') };
}

export default function Page() {
  return <ComponentsPage />;
}
