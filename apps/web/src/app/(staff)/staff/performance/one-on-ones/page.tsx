import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OneOnOnesPage } from '../../../../../components/performance/people/one-on-ones-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('performanceFeedback.oneOnOnes');
  return { title: t('title') };
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ with?: string | string[] }>;
}) {
  const { with: withParam } = await searchParams;
  const withPersonId = Array.isArray(withParam) ? withParam[0] : withParam;
  return <OneOnOnesPage withPersonId={withPersonId || undefined} />;
}
