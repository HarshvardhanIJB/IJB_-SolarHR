import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VersionPage } from '../../../../../../../components/rules/version-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules.version');
  return { title: t('metaTitle') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <VersionPage id={(await params).id} />;
}
