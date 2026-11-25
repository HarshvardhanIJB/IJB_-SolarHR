import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VerifyListPage } from '../../../../../components/expenses/verify-list-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('expenses.verifyList');
  return { title: t('title') };
}

export default function Page() {
  return <VerifyListPage />;
}
