import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { JoinersPage } from '../../../../components/joining/joiners-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('joiners') };
}

export default function Page() {
  return <JoinersPage />;
}
