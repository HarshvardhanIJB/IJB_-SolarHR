import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyAccessPage } from '../../../../../components/access/my-access-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('access.mine');
  return { title: t('title') };
}

export default function Page() {
  return <MyAccessPage />;
}
