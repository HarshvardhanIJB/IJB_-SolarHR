import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BoardPage } from '../../../../../../components/reports/builder/board-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports');
  return { title: t('builder.boards') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BoardPage id={id} />;
}
