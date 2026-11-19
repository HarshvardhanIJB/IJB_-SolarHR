import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { RecordPattern } from '../../../../../components/showcase/patterns/record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.record');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <RecordPattern />
    </Suspense>
  );
}
