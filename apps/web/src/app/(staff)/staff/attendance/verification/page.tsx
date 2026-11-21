import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { VerificationPage } from '../../../../../components/period-close/verification-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('periodClose.verification');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <VerificationPage />
    </Suspense>
  );
}
