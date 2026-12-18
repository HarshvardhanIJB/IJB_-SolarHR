import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoanRecord } from '../../../../../../components/loans/loan-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('loans.record');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LoanRecord loanId={id} base="me" />;
}
