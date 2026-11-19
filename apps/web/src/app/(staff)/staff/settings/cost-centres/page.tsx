import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CostCentresPage } from '../../../../../components/org/master-pages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('costCentres') };
}

export default function Page() {
  return <CostCentresPage />;
}
