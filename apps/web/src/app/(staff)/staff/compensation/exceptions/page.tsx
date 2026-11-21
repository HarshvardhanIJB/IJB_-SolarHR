import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ExceptionsPage } from '../../../../../components/compensation/exceptions-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.exceptions');
  return { title: t('title') };
}

export default function Page() {
  return <ExceptionsPage />;
}
