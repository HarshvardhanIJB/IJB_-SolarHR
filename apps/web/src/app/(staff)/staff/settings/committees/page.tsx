import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CommitteesPage } from '../../../../../components/helpdesk/committees-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('helpdesk.committees');
  return { title: t('title') };
}

export default function Page() {
  return <CommitteesPage />;
}
