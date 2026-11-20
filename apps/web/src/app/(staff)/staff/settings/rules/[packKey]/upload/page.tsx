import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { firstParam, parseScope } from '../../../../../../../components/rules/search-params';
import { UploadTablePage } from '../../../../../../../components/rules/upload-table-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules.upload');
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
  return (
    <UploadTablePage
      packKey={packKey}
      scope={parseScope(query)}
      baseVersionId={firstParam(query.v)}
    />
  );
}
