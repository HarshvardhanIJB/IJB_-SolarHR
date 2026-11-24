import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { JournalPage } from '../../../../../../../components/payroll-outputs/journal-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payrollOutputs.journal');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <JournalPage runId={id} />;
}
