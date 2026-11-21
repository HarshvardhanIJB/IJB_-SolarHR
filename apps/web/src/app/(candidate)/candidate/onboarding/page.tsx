import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CandidateOnboardingPage } from '../../../../components/onboarding/candidate-onboarding';

// The title never carries a name, a number or a step's data.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding.candidate');
  return { title: t('pageTitle') };
}

export default function Page() {
  return (
    <Suspense>
      <CandidateOnboardingPage />
    </Suspense>
  );
}
