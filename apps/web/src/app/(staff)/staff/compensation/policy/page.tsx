import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PolicyPage } from '../../../../../components/compensation/policy-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.policy');
  return { title: t('title') };
}

export default function Page() {
  return <PolicyPage />;
}
