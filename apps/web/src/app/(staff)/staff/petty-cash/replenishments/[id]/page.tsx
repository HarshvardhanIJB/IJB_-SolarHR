import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ReplenishmentRecord } from '../../../../../../components/petty-cash/replenishment-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pettyCash.replenishment');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ReplenishmentRecord replenishmentId={id} />;
}
