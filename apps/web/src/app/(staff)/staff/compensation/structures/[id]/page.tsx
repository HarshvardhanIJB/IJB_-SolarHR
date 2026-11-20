import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StructurePage } from '../../../../../../components/compensation/structure-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.structure');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StructurePage structureId={id} />;
}
