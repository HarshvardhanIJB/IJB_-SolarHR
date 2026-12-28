import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BoardsPage } from '../../../../../components/reports/builder/boards-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports');
  return { title: t('builder.boards') };
}

export default function Page() {
  return <BoardsPage />;
}
