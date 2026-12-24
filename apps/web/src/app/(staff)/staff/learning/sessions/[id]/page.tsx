import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SessionPage } from '../../../../../../components/learning/sessions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.session');
  return { title: t('pageTitle') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SessionPage sessionId={id} />;
}
