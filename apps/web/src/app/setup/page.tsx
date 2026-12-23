import { defaultAuthPolicy } from '@solarhr/core';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { SetupForm } from '../../components/setup/setup-form';
import { setupAvailable } from '../../lib/setup';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.firstRun');
  return { title: t('title') };
}

/** The first run of a real site. Exists only until it has been used (lib/setup.ts). */
export default async function Page() {
  if (!(await setupAvailable())) notFound();
  return <SetupForm minLength={defaultAuthPolicy.minPasswordLength} />;
}
