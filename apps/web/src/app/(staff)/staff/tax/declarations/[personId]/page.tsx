import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { DeclarationRecordPage } from '../../../../../../components/tax-declarations/record-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('taxDeclarations.record');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ personId: string }> }) {
  const { personId } = await params;
  if (!z.uuid().safeParse(personId).success) notFound();
  return <DeclarationRecordPage personId={personId} />;
}
