import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RunPage } from '../../../../../../components/payroll-run/run-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollRun.runs');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RunPage runId={id} />;
}
