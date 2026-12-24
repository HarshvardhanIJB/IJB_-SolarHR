import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PolicyReportPage } from '../../../../../../components/engagement/policies-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('policies.meta') };
}

export default async function Page({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return <PolicyReportPage policyKey={key} />;
}
