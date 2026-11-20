import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { KitImportWizard } from '../../../../../../components/imports/kit-import';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('people.import');
  return { title: t('statutory.title') };
}

export default async function Page() {
  const t = await getTranslations('people.import');
  return <KitImportWizard specKey="people.statutory" title={t('statutory.title')} />;
}
