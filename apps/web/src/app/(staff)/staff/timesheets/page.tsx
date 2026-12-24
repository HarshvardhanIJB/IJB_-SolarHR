import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyWeekPage } from '../../../../components/timesheets/my-week-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('timesheets.week');
  return { title: t('title') };
}

export default function Page() {
  return <MyWeekPage />;
}
