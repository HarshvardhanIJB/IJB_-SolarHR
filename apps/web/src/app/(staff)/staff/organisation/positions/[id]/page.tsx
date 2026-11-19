import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PositionRecord } from '../../../../../../components/org/position-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('position') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PositionRecord id={id} />;
}
