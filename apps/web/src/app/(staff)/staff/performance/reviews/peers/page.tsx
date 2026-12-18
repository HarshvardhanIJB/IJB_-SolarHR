import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PeersPage } from '../../../../../../components/performance/reviews/peers-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceReviews.peerFeedback');
  return { title: t('title') };
}

export default function Page() {
  return <PeersPage />;
}
