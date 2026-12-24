import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TeamIncentivesPage } from '../../../../../components/incentives/team-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incentives.team');
  return { title: t('title') };
}

export default function Page() {
  return <TeamIncentivesPage />;
}
