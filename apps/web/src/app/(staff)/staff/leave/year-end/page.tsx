import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { YearEndPage } from '../../../../../components/leave/year-end-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.yearEnd');
  return { title: t('title') };
}

export default function Page() {
  return <YearEndPage />;
}
