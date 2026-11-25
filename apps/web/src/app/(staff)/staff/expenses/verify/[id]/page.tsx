import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VerifyDesk } from '../../../../../../components/expenses/verify-desk';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('expenses.desk');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <VerifyDesk claimId={id} />;
}
