import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoanChangeRedirect } from '../../../../../../components/loans/change-redirect';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('loans.record');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LoanChangeRedirect changeId={id} />;
}
