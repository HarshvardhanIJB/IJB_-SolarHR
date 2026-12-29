import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MessageDeliveryPage } from '../../../../../components/delivery/message-delivery-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('delivery');
  return { title: t('title') };
}

export default function Page() {
  return <MessageDeliveryPage />;
}
