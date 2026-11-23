import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ProbationTrackerPage } from '../../../../../components/joining/probation-tracker';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('probation') };
}

export default function Page() {
  return <ProbationTrackerPage />;
}
