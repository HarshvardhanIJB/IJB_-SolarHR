import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { RulePage } from '../../../../../../components/automation/rule-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation.list');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RulePage ruleId={id} />;
}
