import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NewHandoverPage } from '../../../../../../components/assets/new-handover-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('handover') };
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ person?: string | string[] }>;
}) {
  const { person } = await searchParams;
  return <NewHandoverPage {...(typeof person === 'string' ? { personId: person } : {})} />;
}
