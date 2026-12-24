import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SettingsPage } from '../../../../../components/petty-cash/settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pettyCash.settings');
  return { title: t('title') };
}

export default function Page() {
  return <SettingsPage />;
}
