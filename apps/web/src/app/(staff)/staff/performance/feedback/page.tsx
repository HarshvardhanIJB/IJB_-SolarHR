import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { FeedbackPage } from '../../../../../components/performance/people/feedback-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceFeedback.feedback');
  return { title: t('title') };
}

export default function Page() {
  return <FeedbackPage />;
}
