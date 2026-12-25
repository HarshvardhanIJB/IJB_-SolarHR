import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PaymentRecord } from '../../../../../../components/petty-cash/payment-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pettyCash.payment');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PaymentRecord draftId={id} />;
}
