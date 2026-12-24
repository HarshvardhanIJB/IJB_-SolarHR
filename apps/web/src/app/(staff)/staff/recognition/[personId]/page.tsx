import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PersonRecognitionPage } from '../../../../../components/engagement/person-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('recognition.meta') };
}

export default async function Page({ params }: { params: Promise<{ personId: string }> }) {
  const { personId } = await params;
  return <PersonRecognitionPage personId={personId} />;
}
