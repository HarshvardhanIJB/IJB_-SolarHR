import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CataloguePage } from '../../../../../components/learning/course';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.catalogue');
  return { title: t('title') };
}

export default function Page() {
  return <CataloguePage />;
}
