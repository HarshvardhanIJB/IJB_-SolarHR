import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CalibrationPage } from '../../../../../components/performance/cycles/calibration-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceCycles.calibration');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <CalibrationPage />
    </Suspense>
  );
}
