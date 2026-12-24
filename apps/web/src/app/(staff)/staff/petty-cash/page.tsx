import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { FloatsPage } from '../../../../../components/petty-cash/floats-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pettyCash.floats');
  return { title: t('title') };
}

export default function Page() {
  return <FloatsPage />;
}
