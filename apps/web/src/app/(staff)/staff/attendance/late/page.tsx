import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LatePage } from '../../../../../components/attendance/late-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('attendance.lateReview');
  return { title: t('title') };
}

export default function Page() {
  return <LatePage />;
}
