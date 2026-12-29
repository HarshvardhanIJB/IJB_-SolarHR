import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SlipPage } from '../../../../../../components/payroll-outputs/slip-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.slip');
  return { title: t('payslip') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await getTranslations('payrollOutputs.me');
  return (
    <SlipPage
      slipId={id}
      back={{ href: '/staff/me/payslips', label: t('title') }}
      register="personal"
    />
  );
}
