import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DayCodesPage } from '../../../../../components/attendance/day-codes-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('attendance.codes');
  return { title: t('title') };
}

export default function Page() {
  return <DayCodesPage />;
}
