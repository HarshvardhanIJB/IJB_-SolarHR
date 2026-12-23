import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyCasesPage } from '../../../../components/helpdesk/cases-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.cases');
  return { title: t('title') };
}

export default function Page() {
  return <MyCasesPage />;
}
