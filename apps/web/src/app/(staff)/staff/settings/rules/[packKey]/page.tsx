import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PackPage } from '../../../../../../components/rules/pack-page';
import { firstParam, parseScope } from '../../../../../../components/rules/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules.pack');
  return { title: t('metaTitle') };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ packKey: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { packKey } = await params;
  const query = await searchParams;
  return <PackPage packKey={packKey} initial={parseScope(query)} selected={firstParam(query.v)} />;
}
