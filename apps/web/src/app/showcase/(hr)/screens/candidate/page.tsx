import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CandidateScreen } from '../../../../../components/showcase/screens/candidate';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('candidate') };
}

export default function Page() {
  return (
    <Suspense>
      <CandidateScreen />
    </Suspense>
  );
}
