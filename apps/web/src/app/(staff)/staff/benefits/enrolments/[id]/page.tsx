import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EnrolmentRecord } from '../../../../../../components/benefits/enrolment-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('benefits.enrolment');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EnrolmentRecord enrolmentId={id} />;
}
