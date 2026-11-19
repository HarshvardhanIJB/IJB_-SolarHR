import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { EmptyPattern } from '../../../../../components/showcase/patterns/empty';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.empty');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <EmptyPattern />
    </Suspense>
  );
}
