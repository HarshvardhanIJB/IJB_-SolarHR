import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { OpeningPersonPage } from '../../../../../../../components/opening-pay/person-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('openingPay.person');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ personId: string }> }) {
  const { personId } = await params;
  if (!z.uuid().safeParse(personId).success) notFound();
  return <OpeningPersonPage personId={personId} />;
}
