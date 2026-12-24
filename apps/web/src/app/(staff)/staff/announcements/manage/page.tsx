import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ManageAnnouncementsPage } from '../../../../../components/engagement/manage-announcements-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('manageAnnouncements.meta') };
}

export default function Page() {
  return <ManageAnnouncementsPage />;
}
