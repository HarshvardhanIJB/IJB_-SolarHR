import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { PipelineScreen } from '../../../../../components/showcase/screens/pipeline';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('pipeline') };
}

export default function Page() {
  return (
    <Suspense>
      <PipelineScreen />
    </Suspense>
  );
}
