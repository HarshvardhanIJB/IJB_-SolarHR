import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClaimRecord } from '../../../../../../components/expenses/claim-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('expenses.record');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClaimRecord claimId={id} base="staff" />;
}
