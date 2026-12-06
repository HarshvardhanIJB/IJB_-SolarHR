import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { FilingPage } from '../../../../../../components/statutory/filing-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('statutory.calendar');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <FilingPage obligationId={id} />;
}
