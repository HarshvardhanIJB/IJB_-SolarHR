import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EntityRecord } from '../../../../../../components/company/entity-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('company.nav');
  return { title: t('entities') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EntityRecord id={id} />;
}
