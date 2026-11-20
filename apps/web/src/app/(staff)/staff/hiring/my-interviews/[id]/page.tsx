import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { InterviewWorkspace } from '../../../../../../components/hiring/interview-workspace';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('interviews.workspace');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <InterviewWorkspace id={id} />;
}
