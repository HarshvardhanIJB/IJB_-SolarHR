import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CyclesPage } from '../../../../components/incentives/cycles-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('incentives.cycles');
  return { title: t('title') };
}

export default function Page() {
  return <CyclesPage />;
}
