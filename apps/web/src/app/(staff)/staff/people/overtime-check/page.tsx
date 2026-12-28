import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OvertimeCheckPage } from '../../../../../components/people/overtime-check-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('people.overtimeCheck');
  return { title: t('title') };
}

export default function Page() {
  return <OvertimeCheckPage />;
}
