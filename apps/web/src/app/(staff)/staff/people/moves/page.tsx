import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MovesPage } from '../../../../../components/movements/list-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('movements.meta');
  return { title: t('list') };
}

export default function Page() {
  return <MovesPage />;
}
