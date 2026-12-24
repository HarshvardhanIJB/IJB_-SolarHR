import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PolicyRecord } from '../../../../../../components/benefits/policy-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('benefits.policy');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PolicyRecord policyId={id} />;
}
