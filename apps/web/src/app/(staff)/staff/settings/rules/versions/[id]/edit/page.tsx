import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EditVersionPage } from '../../../../../../../../components/rules/edit-version-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules.edit');
  return { title: t('metaTitle') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <EditVersionPage id={(await params).id} />;
}
