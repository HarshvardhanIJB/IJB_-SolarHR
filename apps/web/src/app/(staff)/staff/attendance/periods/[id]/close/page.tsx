import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClosePage } from '../../../../../../../components/period-close/close-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('periodClose.close');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClosePage periodId={id} />;
}
