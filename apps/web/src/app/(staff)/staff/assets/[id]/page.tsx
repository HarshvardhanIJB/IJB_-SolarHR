import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AssetPage } from '../../../../../components/assets/asset-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('asset') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AssetPage assetId={id} />;
}
