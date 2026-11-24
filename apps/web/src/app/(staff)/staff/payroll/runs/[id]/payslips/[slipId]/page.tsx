import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SlipPage } from '../../../../../../../../components/payroll-outputs/slip-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.slip');
  return { title: t('payslip') };
}

export default async function Page({
  params,
}: {
  params: Promise<{ id: string; slipId: string }>;
}) {
  const { id, slipId } = await params;
  const t = await getTranslations('payrollOutputs.runSlips');
  return (
    <SlipPage
      slipId={slipId}
      back={{ href: `/staff/payroll/runs/${id}/payslips`, label: t('title') }}
    />
  );
}
