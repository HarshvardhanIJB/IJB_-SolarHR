import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PipelineBoard } from '../../../../../../../components/hiring/pipeline-board';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pipeline.nav');
  return { title: t('pipeline') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PipelineBoard openingId={id} />;
}
