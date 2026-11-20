import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CandidatesPage } from '../../../../../components/hiring/candidates-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pipeline.nav');
  return { title: t('candidates') };
}

export default function Page() {
  return <CandidatesPage />;
}
