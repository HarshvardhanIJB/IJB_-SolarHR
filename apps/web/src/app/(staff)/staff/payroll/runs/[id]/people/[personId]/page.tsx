import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SheetPage } from '../../../../../../../../components/payroll-run/sheet-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollRun.sheet');
  return { title: t('heroLabel') };
}

export default async function Page({
  params,
}: {
  params: Promise<{ id: string; personId: string }>;
}) {
  const { id, personId } = await params;
  return <SheetPage runId={id} personId={personId} />;
}
