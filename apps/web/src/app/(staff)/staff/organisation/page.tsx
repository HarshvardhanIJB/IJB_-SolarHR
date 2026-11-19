import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PositionsPage } from '../../../../components/org/positions-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('positions') };
}

export default function Page() {
  return <PositionsPage />;
}
