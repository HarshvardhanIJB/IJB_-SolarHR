import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { FaqRecordPage } from '../../../../../../components/helpdesk/faq-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.faq');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <FaqRecordPage id={id} />;
}
