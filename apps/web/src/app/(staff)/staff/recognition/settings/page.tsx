import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SetupPage } from '../../../../../components/engagement/setup-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('setup.meta') };
}

export default function Page() {
  return <SetupPage />;
}
