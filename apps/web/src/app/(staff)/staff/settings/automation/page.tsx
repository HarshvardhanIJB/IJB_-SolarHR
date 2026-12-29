import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { RulesPage } from '../../../../../components/automation/rules-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation.list');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <RulesPage />
    </Suspense>
  );
}
