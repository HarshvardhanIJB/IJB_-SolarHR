import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ApprovalLimitsPage } from '../../../../../components/company/approval-limits-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('company.nav');
  return { title: t('limits') };
}

export default function Page() {
  return <ApprovalLimitsPage />;
}
