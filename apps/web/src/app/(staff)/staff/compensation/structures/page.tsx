import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StructuresPage } from '../../../../../components/compensation/structures-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.structures');
  return { title: t('title') };
}

export default function Page() {
  return <StructuresPage />;
}
