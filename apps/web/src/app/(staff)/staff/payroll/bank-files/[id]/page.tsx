import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BankFileRedirect } from '../../../../../../components/payroll-outputs/bank-file-redirect';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.bank');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BankFileRedirect fileId={id} />;
}
