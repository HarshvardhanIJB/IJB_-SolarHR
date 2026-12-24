import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { AnalyticsDetail } from '../../../../../../components/hiring-analytics/detail';
import { MEASURES, type Measure } from '../../../../../../components/hiring-analytics/measures';

type Props = { params: Promise<{ measure: string }> };

const measureOf = (value: string) => MEASURES.find((m): m is Measure => m === value);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const t = await getTranslations('analytics');
  const measure = measureOf((await params).measure);
  return { title: measure ? t(`measures.${measure}`) : t('title') };
}

export default async function Page({ params }: Props) {
  const measure = measureOf((await params).measure);
  if (!measure) notFound();
  return (
    <Suspense>
      <AnalyticsDetail measure={measure} />
    </Suspense>
  );
}
