import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LossOfPayPage } from '../../../../../components/leave/lop-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.lop');
  return { title: t('title') };
}

export default function Page() {
  return <LossOfPayPage />;
}
