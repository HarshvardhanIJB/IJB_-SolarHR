import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ProbationRecordPage } from '../../../../../../components/joining/probation-record';

// The title never carries a name or a number.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('probationRecord') };
}

export default async function Page({ params }: { params: Promise<{ employmentId: string }> }) {
  const { employmentId } = await params;
  return <ProbationRecordPage employmentId={employmentId} />;
}
