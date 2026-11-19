import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { KitImportWizard } from '../../../../../../components/imports/kit-import';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('importDepartments') };
}

export default async function Page() {
  const t = await getTranslations('org.nav');
  return <KitImportWizard specKey="core.departments" title={t('importDepartments')} />;
}
