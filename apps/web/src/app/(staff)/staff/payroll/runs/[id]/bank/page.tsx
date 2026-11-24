import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BankPage } from '../../../../../../../components/payroll-outputs/bank-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.bank');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BankPage runId={id} />;
}
