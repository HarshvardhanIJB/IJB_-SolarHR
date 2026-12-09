import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BonusRunPage } from '../../../../../../components/settlements/bonus-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settlements.bonus');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BonusRunPage runId={id} />;
}
