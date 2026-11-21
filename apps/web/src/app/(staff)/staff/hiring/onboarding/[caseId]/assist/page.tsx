import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AssistPage } from '../../../../../../../components/onboarding/assist-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding.assist');
  return { title: t('pageTitle') };
}

export default async function Page({ params }: { params: Promise<{ caseId: string }> }) {
  const { caseId } = await params;
  return <AssistPage caseId={caseId} />;
}
