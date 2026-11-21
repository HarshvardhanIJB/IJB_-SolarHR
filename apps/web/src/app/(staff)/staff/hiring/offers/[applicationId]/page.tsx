import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OfferWorkspace } from '../../../../../../components/offers/offer-workspace';

// The title never carries a name or an amount.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offers.list');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ applicationId: string }> }) {
  const { applicationId } = await params;
  return <OfferWorkspace applicationId={applicationId} />;
}
