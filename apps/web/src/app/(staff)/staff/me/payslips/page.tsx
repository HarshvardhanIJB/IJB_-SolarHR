import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyPayslipsPage } from '../../../../../components/payroll-outputs/my-payslips-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.me');
  return { title: t('title') };
}

export default function Page() {
  return <MyPayslipsPage />;
}
