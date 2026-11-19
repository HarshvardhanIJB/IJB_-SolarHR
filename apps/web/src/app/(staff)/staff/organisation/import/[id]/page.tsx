import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HierarchyImportWizard } from '../../../../../../components/org/hierarchy-import';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('import') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <HierarchyImportWizard batchId={id} />;
}
