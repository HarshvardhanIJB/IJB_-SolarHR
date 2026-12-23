import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { GoLivePage } from '../../../../../components/go-live/go-live-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('goLive.page');
  return { title: t('title') };
}

export default function Page() {
  return <GoLivePage />;
}
