import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StaffCalendarsPage } from '../../../../../components/calendar-sync/staff-calendars-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('calendarSync');
  return { title: t('title') };
}

export default function Page() {
  return <StaffCalendarsPage />;
}
