import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ExitPage } from '../../../../../../components/offboarding/exit-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offboarding.meta');
  return { title: t('record') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ExitPage caseId={id} />;
}
