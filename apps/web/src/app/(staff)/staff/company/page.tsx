import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OrganisationPage } from '../../../../components/home/organisation-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('home.meta');
  return { title: t('company') };
}

export default function Page() {
  return <OrganisationPage />;
}
