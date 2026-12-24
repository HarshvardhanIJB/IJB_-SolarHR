import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ChangeLanding } from '../../../../../../../components/company/change-landing';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('company.pending');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ChangeLanding id={id} />;
}
