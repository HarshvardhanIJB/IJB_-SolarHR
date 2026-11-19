import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CanvasPattern } from '../../../../../components/showcase/patterns/canvas';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.canvas');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <CanvasPattern />
    </Suspense>
  );
}
