import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TeamPage } from '../../../../../components/leave/team-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.team');
  return { title: t('title') };
}

export default function Page() {
  return <TeamPage />;
}
