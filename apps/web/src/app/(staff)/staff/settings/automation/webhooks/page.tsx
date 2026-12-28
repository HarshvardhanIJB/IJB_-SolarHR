import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { WebhooksPage } from '../../../../../../components/automation/webhooks-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation.webhooks');
  return { title: t('title') };
}

export default function Page() {
  return <WebhooksPage />;
}
