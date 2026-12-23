import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DocumentTypesPage } from '../../../../../components/company/document-types-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('company.nav');
  return { title: t('documentTypes') };
}

export default function Page() {
  return <DocumentTypesPage />;
}
