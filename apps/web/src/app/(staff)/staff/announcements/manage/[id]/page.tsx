import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AnnouncementRecordPage } from '../../../../../../components/engagement/announcement-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('manageAnnouncements.meta') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AnnouncementRecordPage announcementId={id} />;
}
