import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PersonRecord } from '../../../../../../components/performance/people/person-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceFeedback.person');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ personId: string }> }) {
  const { personId } = await params;
  return <PersonRecord personId={personId} />;
}
