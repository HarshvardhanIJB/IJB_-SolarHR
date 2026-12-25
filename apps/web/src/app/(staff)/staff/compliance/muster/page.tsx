import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MusterPage } from '../../../../../components/statutory/muster-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('statutory.muster');
  return { title: t('title') };
}

export default function Page() {
  return <MusterPage />;
}
