import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CoursePage } from '../../../../../../components/learning/course';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('learning.course');
  return { title: t('pageTitle') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CoursePage trainingId={id} />;
}
