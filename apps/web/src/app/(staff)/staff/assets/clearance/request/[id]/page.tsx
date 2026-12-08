import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClearanceRequestRedirect } from '../../../../../../../components/assets/clearances-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('clearance') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ClearanceRequestRedirect clearanceId={id} />;
}
