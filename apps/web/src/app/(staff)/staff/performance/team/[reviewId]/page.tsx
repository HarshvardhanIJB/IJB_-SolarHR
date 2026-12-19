import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ReviewRecord } from '../../../../../../components/performance/reviews/review-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceReviews.record');
  return { title: t('pageTitle') };
}

export default async function Page({ params }: { params: Promise<{ reviewId: string }> }) {
  const { reviewId } = await params;
  return <ReviewRecord reviewId={reviewId} />;
}
