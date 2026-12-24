import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TeamTimesheetsPage } from '../../../../../components/timesheets/team-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('timesheets.team');
  return { title: t('title') };
}

export default function Page() {
  return <TeamTimesheetsPage />;
}
