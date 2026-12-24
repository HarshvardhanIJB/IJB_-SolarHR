import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EnrolWizard } from '../../../../../../components/benefits/enrol-wizard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('benefits.wizard');
  return { title: t('title') };
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ policy?: string }>;
}) {
  const { policy } = await searchParams;
  return <EnrolWizard policyId={policy ?? ''} />;
}
