import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TaxSettingsPage } from '../../../../../components/tax-declarations/settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('taxDeclarations.settings');
  return { title: t('title') };
}

export default function Page() {
  return <TaxSettingsPage />;
}
