import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TrackingPage } from '../../../../../components/learning/tracking';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.tracking');
  return { title: t('title') };
}

export default function Page() {
  return <TrackingPage />;
}
