import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyAssetsPage } from '../../../../../components/assets/my-assets-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('mine') };
}

export default function Page() {
  return <MyAssetsPage />;
}
