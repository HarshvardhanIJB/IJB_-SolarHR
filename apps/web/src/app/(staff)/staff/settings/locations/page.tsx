import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LocationsPage } from '../../../../../components/company/locations-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('company.nav');
  return { title: t('locations') };
}

export default function Page() {
  return <LocationsPage />;
}
