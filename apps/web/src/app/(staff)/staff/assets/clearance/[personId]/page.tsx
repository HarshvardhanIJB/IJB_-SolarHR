import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClearancePage } from '../../../../../../components/assets/clearance-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('clearance') };
}

export default async function Page({ params }: { params: Promise<{ personId: string }> }) {
  const { personId } = await params;
  return <ClearancePage personId={personId} />;
}
