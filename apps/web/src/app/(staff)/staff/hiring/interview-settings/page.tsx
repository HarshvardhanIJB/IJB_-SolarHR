import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { InterviewSettingsPage } from '../../../../../components/hiring/interview-settings-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('interviews.settings');
  return { title: t('title') };
}

export default function Page() {
  return <InterviewSettingsPage />;
}
