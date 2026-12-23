import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SchemeRecord } from '../../../../../../components/incentives/scheme-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incentives.scheme');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SchemeRecord schemeId={id} />;
}
