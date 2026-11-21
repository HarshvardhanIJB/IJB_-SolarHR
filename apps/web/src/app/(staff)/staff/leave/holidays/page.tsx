import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HolidaysPage } from '../../../../../components/leave/holidays-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.holidays');
  return { title: t('title') };
}

export default function Page() {
  return <HolidaysPage />;
}
