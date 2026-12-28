import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AbsenceListPage } from '../../../../../../components/offboarding/absence-list-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offboarding.meta');
  return { title: t('absences') };
}

export default function Page() {
  return <AbsenceListPage />;
}
