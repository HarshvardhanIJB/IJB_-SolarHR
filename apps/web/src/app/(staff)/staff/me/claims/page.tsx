import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyClaimsPage } from '../../../../../components/expenses/my-claims-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('expenses.me');
  return { title: t('title') };
}

export default function Page() {
  return <MyClaimsPage />;
}
