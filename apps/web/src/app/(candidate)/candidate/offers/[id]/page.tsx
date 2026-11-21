import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CandidateOfferPage } from '../../../../../components/offers/candidate-offer';

// The title never carries a name or an amount.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offers.candidate');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CandidateOfferPage offerId={id} />;
}
