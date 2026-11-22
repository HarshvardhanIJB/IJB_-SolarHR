import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PersonRecord } from '../../../../../components/people/person-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('people.nav');
  return { title: t('person') };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { id } = await params;
  const { tab } = await searchParams;
  return <PersonRecord personId={id} {...(typeof tab === 'string' ? { initialTab: tab } : {})} />;
}
