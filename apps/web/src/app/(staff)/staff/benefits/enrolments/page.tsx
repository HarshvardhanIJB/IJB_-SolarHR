import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EnrolmentsPage } from '../../../../../components/benefits/enrolments-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('benefits.enrolments');
  return { title: t('title') };
}

export default function Page() {
  return <EnrolmentsPage />;
}
