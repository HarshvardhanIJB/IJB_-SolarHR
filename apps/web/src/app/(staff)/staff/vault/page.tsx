import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VaultOverviewPage } from '../../../../components/vault/overview-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('vault.overview');
  return { title: t('title') };
}

export default function Page() {
  return <VaultOverviewPage />;
}
