import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NewMovePage } from '../../../../../../components/movements/new-move-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('movements.meta');
  return { title: t('new') };
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ person?: string | string[] }>;
}) {
  const { person } = await searchParams;
  return <NewMovePage {...(typeof person === 'string' ? { personId: person } : {})} />;
}
