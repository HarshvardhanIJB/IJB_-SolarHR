import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { SettingsPage } from '../../../../../components/statutory/settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('statutory.settings');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <SettingsPage />
    </Suspense>
  );
}
