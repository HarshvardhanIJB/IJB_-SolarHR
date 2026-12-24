import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AnnouncementsPage } from '../../../../components/engagement/announcements-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('announcements.meta') };
}

export default function Page() {
  return <AnnouncementsPage />;
}
