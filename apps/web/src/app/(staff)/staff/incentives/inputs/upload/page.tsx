import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { KitImportWizard } from '../../../../../../components/imports/kit-import';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incentives.inputs');
  return { title: t('uploadTitle') };
}

export default async function Page() {
  const t = await getTranslations('incentives.inputs');
  return <KitImportWizard specKey="incentives.inputs" title={t('uploadTitle')} />;
}
