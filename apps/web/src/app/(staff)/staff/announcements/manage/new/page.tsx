import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AnnouncementRecordPage } from '../../../../../../components/engagement/announcement-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('manageAnnouncements.meta') };
}

export default function Page() {
  return <AnnouncementRecordPage announcementId={null} />;
}
