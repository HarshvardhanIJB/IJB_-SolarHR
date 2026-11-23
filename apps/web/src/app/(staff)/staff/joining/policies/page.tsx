import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PoliciesPage } from '../../../../../components/joining/policies-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('policies') };
}

export default function Page() {
  return <PoliciesPage />;
}
