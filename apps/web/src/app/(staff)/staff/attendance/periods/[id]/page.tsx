import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LinePage } from '../../../../../../components/period-close/line-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('periodClose.line');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LinePage periodId={id} />;
}
