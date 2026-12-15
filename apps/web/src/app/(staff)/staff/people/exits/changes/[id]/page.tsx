import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ExitChangeRedirect } from '../../../../../../../components/offboarding/change-redirect';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offboarding.meta');
  return { title: t('record') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ExitChangeRedirect changeId={id} />;
}
