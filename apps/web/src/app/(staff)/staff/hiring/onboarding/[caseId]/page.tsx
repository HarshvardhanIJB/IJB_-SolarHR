import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DeskCasePage } from '../../../../../../components/onboarding/desk-case';

// The title never carries a name or a number.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding.desk');
  return { title: t('pageTitle') };
}

export default async function Page({ params }: { params: Promise<{ caseId: string }> }) {
  const { caseId } = await params;
  return <DeskCasePage caseId={caseId} />;
}
