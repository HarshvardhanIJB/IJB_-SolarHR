import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClearanceQueuePage } from '../../../../../../components/offboarding/clearance-queue-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offboarding.meta');
  return { title: t('queue') };
}

export default function Page() {
  return <ClearanceQueuePage />;
}
