import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { JoiningSettingsPage } from '../../../../../components/joining/settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('settings') };
}

export default function Page() {
  return <JoiningSettingsPage />;
}
