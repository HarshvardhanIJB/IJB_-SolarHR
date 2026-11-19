import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { VerificationScreen } from '../../../../../components/showcase/screens/verification';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('verification') };
}

export default function Page() {
  return (
    <Suspense>
      <VerificationScreen />
    </Suspense>
  );
}
