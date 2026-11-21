import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RequestsPage } from '../../../../../components/leave/requests-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.requests');
  return { title: t('title') };
}

export default function Page() {
  return <RequestsPage />;
}
