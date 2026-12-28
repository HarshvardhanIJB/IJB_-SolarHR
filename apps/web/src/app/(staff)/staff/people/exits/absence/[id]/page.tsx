import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AbsenceCasePage } from '../../../../../../../components/offboarding/absence-case-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offboarding.meta');
  return { title: t('absence') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AbsenceCasePage caseId={id} />;
}
