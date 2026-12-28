import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ExtraWorkPage } from '../../../../../components/attendance/extra-work-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('attendance.extraWork');
  return { title: t('title') };
}

export default function Page() {
  return <ExtraWorkPage />;
}
