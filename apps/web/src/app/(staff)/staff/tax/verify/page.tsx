import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { VerifyPage } from '../../../../../components/tax-declarations/verify-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('taxDeclarations.verify');
  return { title: t('title') };
}

export default function Page() {
  return <VerifyPage />;
}
