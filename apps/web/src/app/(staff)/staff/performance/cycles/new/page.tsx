import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CycleWizard } from '../../../../../../components/performance/cycles/cycle-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceCycles.wizard');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <CycleWizard />
    </Suspense>
  );
}
