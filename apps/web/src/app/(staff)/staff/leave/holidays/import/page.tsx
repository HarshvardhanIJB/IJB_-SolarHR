import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { KitImportWizard } from '../../../../../../components/imports/kit-import';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.holidays');
  return { title: t('importTitle') };
}

export default async function Page() {
  const t = await getTranslations('leave.holidays');
  return <KitImportWizard specKey="leave.holidays" title={t('importTitle')} />;
}
