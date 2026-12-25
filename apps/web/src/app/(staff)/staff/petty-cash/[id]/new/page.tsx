import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VoucherForm } from '../../../../../../components/petty-cash/voucher-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pettyCash.voucherForm');
  return { title: t('title') };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ draft?: string }>;
}) {
  const { id } = await params;
  const { draft } = await searchParams;
  return <VoucherForm floatId={id} {...(draft ? { draftId: draft } : {})} />;
}
