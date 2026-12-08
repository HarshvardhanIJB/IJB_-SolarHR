import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ReviewPage } from '../../../../../../components/records/review-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('records.meta');
  return { title: t('change') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ReviewPage requestId={id} />;
}
