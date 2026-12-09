import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MovePage } from '../../../../../../components/movements/move-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('movements.meta');
  return { title: t('record') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MovePage movementId={id} />;
}
