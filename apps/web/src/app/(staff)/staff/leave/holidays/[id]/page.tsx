import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CalendarPage } from '../../../../../../components/leave/calendar-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.calendar');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CalendarPage id={id} />;
}
