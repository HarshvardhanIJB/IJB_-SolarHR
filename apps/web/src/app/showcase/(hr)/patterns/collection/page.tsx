import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CollectionPattern } from '../../../../../components/showcase/patterns/collection';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.collection');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <CollectionPattern />
    </Suspense>
  );
}
