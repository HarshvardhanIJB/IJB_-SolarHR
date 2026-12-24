import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClaimsPage } from '../../../../../components/benefits/claims-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('benefits.claims');
  return { title: t('title') };
}

export default function Page() {
  return <ClaimsPage />;
}
