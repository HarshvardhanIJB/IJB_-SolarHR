import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { JobDescriptionsPage } from '../../../../../components/hiring/jd-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.nav');
  return { title: t('jd') };
}

export default function Page() {
  return <JobDescriptionsPage />;
}
