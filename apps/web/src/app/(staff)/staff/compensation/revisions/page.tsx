import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RevisionsPage } from '../../../../../components/compensation/revisions-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.revisions');
  return { title: t('title') };
}

export default function Page() {
  return <RevisionsPage />;
}
