import { getEnv } from '@solarhr/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { SuggestionsPage } from '../../../../../components/demo/suggestions-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('demo.suggestions');
  return { title: t('title') };
}

/** Demo mode only: what reviewers suggested. Not found on any other deployment. */
export default function Page() {
  if (!getEnv().DEMO_MODE) notFound();
  return <SuggestionsPage />;
}
