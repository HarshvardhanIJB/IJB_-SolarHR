import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PersonFilePage } from '../../../../../../components/vault/person-file-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('vault.file');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ personId: string }> }) {
  const { personId } = await params;
  return <PersonFilePage personId={personId} />;
}
