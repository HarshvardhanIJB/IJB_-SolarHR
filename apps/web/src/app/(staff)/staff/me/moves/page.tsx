import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyMovesPage } from '../../../../../components/movements/my-moves-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('movements.meta');
  return { title: t('mine') };
}

export default function Page() {
  return <MyMovesPage />;
}
