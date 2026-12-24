import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PoliciesPage } from '../../../../components/benefits/policies-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('benefits.policies');
  return { title: t('title') };
}

export default function Page() {
  return <PoliciesPage />;
}
