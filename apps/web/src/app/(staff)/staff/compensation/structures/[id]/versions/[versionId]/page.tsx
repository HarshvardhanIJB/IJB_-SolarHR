import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DesignerPage } from '../../../../../../../../components/compensation/designer-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.designer');
  return { title: t('pageTitle') };
}

export default async function Page({
  params,
}: {
  params: Promise<{ id: string; versionId: string }>;
}) {
  const { id, versionId } = await params;
  return <DesignerPage structureId={id} versionId={versionId} />;
}
