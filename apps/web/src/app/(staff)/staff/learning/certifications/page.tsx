import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CertificationsPage } from '../../../../../components/learning/certifications';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.certifications');
  return { title: t('title') };
}

export default function Page() {
  return <CertificationsPage />;
}
