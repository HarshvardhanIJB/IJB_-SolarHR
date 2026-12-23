import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ChangePage } from '../../../../../../../components/access/change-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('access.change');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ChangePage changeId={id} />;
}
