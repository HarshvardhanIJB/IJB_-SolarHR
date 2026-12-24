import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MatrixPage } from '../../../../../components/learning/matrix';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.matrix');
  return { title: t('title') };
}

export default function Page() {
  return <MatrixPage />;
}
