import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CalendarPage } from '../../../../../components/learning/sessions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.calendar');
  return { title: t('title') };
}

export default function Page() {
  return <CalendarPage />;
}
