import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RequisitionRecord } from '../../../../../../components/hiring/requisition-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.nav');
  return { title: t('requisition') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RequisitionRecord id={id} />;
}
