import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyReviewPage } from '../../../../../../components/performance/reviews/my-review-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceReviews.mine');
  return { title: t('title') };
}

export default function Page() {
  return <MyReviewPage />;
}
