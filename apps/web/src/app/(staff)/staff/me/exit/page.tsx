import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyExitPage } from '../../../../../components/offboarding/my-exit-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offboarding.meta');
  return { title: t('mine') };
}

export default function Page() {
  return <MyExitPage />;
}
