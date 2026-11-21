import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ShiftsPage } from '../../../../../components/attendance/shifts-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('attendance.shifts');
  return { title: t('title') };
}

export default function Page() {
  return <ShiftsPage />;
}
