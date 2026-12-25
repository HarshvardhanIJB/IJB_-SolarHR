import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AnnouncementPage } from '../../../../../components/engagement/announcement-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('announcements.meta') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AnnouncementPage announcementId={id} />;
}
