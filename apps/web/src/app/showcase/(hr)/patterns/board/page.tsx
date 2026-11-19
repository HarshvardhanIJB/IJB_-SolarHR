import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { BoardPattern } from '../../../../../components/showcase/patterns/board';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.patterns.board');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <BoardPattern />
    </Suspense>
  );
}
