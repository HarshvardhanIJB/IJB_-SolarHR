import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { BatchPage } from '../../../../../../../components/opening-pay/batch-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('openingPay.person');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await params;
  if (!z.uuid().safeParse(batchId).success) notFound();
  return <BatchPage batchId={batchId} />;
}
