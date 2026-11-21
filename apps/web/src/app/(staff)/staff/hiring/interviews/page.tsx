import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { InterviewsCalendarPage } from '../../../../../components/hiring/interviews-calendar-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('interviews.calendar');
  return { title: t('title') };
}

export default function Page() {
  return <InterviewsCalendarPage />;
}
