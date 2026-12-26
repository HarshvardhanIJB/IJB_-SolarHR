import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { DocumentsPage } from '../../../../../../components/pay-documents/documents-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('payDocuments');
  return { title: t('title') };
}

export default function Page() {
  return (
    <Suspense>
      <DocumentsPage />
    </Suspense>
  );
}
