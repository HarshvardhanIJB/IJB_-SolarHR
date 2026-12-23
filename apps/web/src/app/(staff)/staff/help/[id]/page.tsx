import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CasePage } from '../../../../../components/helpdesk/cases-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.case');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CasePage id={id} />;
}
