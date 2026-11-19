import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { OfferScreen } from '../../../../../components/showcase/screens/offer';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('offer') };
}

export default function Page() {
  return (
    <Suspense>
      <OfferScreen />
    </Suspense>
  );
}
