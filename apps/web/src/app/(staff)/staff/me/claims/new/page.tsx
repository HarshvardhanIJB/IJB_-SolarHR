import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { ClaimWizard } from '../../../../../../components/expenses/claim-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('expenses.wizard');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <ClaimWizard />
    </Suspense>
  );
}
