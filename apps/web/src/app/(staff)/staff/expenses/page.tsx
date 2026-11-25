import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DashboardPage } from '../../../../components/expenses/dashboard-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('expenses.dashboard');
  return { title: t('title') };
}

export default function Page() {
  return <DashboardPage />;
}
