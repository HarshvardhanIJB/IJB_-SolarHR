import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DeskQueuePage } from '../../../../../components/onboarding/desk-queue';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding.queue');
  return { title: t('title') };
}

export default function Page() {
  return <DeskQueuePage />;
}
