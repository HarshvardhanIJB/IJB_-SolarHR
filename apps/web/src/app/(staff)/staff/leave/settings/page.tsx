import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SettingsPage } from '../../../../../components/leave/settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.settings');
  return { title: t('title') };
}

export default function Page() {
  return <SettingsPage />;
}
