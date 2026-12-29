import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CandidateHome } from '../../../components/onboarding/candidate-entry';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.landing');
  return { title: t('candidateTitle') };
}

/** The candidate's home: a greeting, and a way to their joining formalities once they have any. */
export default function Page() {
  return <CandidateHome />;
}
