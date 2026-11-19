import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { WizardPattern } from '../../../../../components/showcase/patterns/wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.wizard');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <WizardPattern />
    </Suspense>
  );
}
