import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CyclePage } from '../../../../../../components/compensation/cycle-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('compensation.increments');
  return { title: t('itemsTitle') };
}

export default async function Page({ params }: { params: Promise<{ cycleId: string }> }) {
  const { cycleId } = await params;
  return <CyclePage cycleId={cycleId} />;
}
