import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RequestsPage } from '../../../../../components/attendance/requests-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('attendance.requests');
  return { title: t('title') };
}

export default function Page() {
  return <RequestsPage />;
}
