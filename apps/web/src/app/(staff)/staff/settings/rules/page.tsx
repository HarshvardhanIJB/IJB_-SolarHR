import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PacksPage } from '../../../../../components/rules/packs-page';
import { parseScope } from '../../../../../components/rules/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules.packs');
  return { title: t('title') };
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <PacksPage initial={parseScope(await searchParams)} />;
}
