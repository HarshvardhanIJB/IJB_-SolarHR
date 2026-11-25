import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PaymentsPage } from '../../../../../components/expenses/payments-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('expenses.payments');
  return { title: t('title') };
}

export default function Page() {
  return <PaymentsPage />;
}
