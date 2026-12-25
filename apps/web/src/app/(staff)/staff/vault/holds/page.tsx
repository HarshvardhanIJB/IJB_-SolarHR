import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { HoldsPage } from '../../../../../components/vault/holds-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('vault.holds');
  return { title: t('title') };
}

export default function Page() {
  return <HoldsPage />;
}
