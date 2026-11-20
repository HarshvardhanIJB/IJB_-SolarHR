import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PipelineSettingsPage } from '../../../../../components/hiring/pipeline-settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pipeline.nav');
  return { title: t('settings') };
}

export default function Page() {
  return <PipelineSettingsPage />;
}
