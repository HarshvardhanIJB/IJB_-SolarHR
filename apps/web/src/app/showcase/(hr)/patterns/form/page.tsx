import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { FormPattern } from '../../../../../components/showcase/patterns/form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.form');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <FormPattern />
    </Suspense>
  );
}
