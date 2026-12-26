import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CandidateKitPage } from '../../../../../components/onboarding/kit-candidate';

// The title never carries a name or a number.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding.kit.candidate');
  return { title: t('pageTitle') };
}

export default function Page() {
  return <CandidateKitPage />;
}
