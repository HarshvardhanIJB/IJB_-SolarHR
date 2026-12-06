import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CompliancePage } from '../../../../components/statutory/calendar-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('statutory.calendar');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <CompliancePage />
    </Suspense>
  );
}
