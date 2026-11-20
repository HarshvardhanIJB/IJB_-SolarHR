import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SignoffPage } from '../../../../../../../../components/rules/signoff-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules.signoff');
  return { title: t('metaTitle') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <SignoffPage versionId={(await params).id} />;
}
