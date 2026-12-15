import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { RunsPage } from '../../../../components/payroll-run/runs-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollRun.runs');
  return { title: t('title') };
}

/** The runs page reads `?new=supplementary…` (WP-39): a static route needs Suspense around it. */
export default function Page() {
  return (
    <Suspense>
      <RunsPage />
    </Suspense>
  );
}
