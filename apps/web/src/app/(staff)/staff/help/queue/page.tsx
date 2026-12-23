import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { QueuePage } from '../../../../../components/helpdesk/cases-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.queue');
  return { title: t('title') };
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string }>;
}) {
  const { filter } = await searchParams;
  return <QueuePage initialFilter={filter} />;
}
