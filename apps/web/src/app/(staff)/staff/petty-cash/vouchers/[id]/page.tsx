import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VoucherRecord } from '../../../../../../components/petty-cash/voucher-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pettyCash.floats');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <VoucherRecord voucherId={id} />;
}
