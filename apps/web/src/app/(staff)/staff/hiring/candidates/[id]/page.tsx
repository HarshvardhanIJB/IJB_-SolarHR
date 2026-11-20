import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CandidateRecord } from '../../../../../../components/hiring/candidate-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('pipeline.nav');
  return { title: t('candidate') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CandidateRecord id={id} />;
}
