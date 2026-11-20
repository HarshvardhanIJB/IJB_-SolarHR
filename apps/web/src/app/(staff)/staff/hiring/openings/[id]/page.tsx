import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OpeningRecord } from '../../../../../../components/hiring/opening-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.nav');
  return { title: t('opening') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <OpeningRecord id={id} />;
}
