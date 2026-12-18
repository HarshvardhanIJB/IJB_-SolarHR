import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyLettersPage } from '../../../../../components/compensation/my-letters-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.letters');
  return { title: t('title') };
}

export default function Page() {
  return <MyLettersPage />;
}
