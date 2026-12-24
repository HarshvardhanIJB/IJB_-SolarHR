import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RecognitionPage } from '../../../../components/engagement/recognition-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('recognition.meta') };
}

export default function Page() {
  return <RecognitionPage />;
}
