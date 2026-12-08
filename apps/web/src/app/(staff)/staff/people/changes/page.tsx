import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ChangeQueuePage } from '../../../../../components/records/queue-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('records.meta');
  return { title: t('changes') };
}

export default function Page() {
  return <ChangeQueuePage />;
}
