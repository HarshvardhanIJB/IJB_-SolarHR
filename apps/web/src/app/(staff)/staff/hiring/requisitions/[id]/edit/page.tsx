import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RequisitionWizard } from '../../../../../../../components/hiring/requisition-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.nav');
  return { title: t('newRequisition') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RequisitionWizard draftId={id} />;
}
