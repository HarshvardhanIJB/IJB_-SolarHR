import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { JoiningEntry } from '../../../components/joining/entry';
import { OnboardingEntry } from '../../../components/onboarding/candidate-entry';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.landing');
  return { title: t('candidateTitle') };
}

/** The candidate's home: a greeting, and a way to their joining formalities once they have any. */
export default async function Page() {
  const t = await getTranslations('auth.landing');
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-title-1 md:text-display">{t('candidateTitle')}</h1>
      <p className="text-headline font-normal text-text-2">{t('candidateBody')}</p>
      <OnboardingEntry />
      <JoiningEntry />
    </section>
  );
}
