import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RunPayslipsPage } from '../../../../../../../components/payroll-outputs/run-payslips-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.runSlips');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RunPayslipsPage runId={id} />;
}
