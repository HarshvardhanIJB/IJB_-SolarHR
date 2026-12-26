import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { KitPartsPage } from '../../../../components/onboarding/kit-parts';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding.kit.parts');
  return { title: t('pageTitle') };
}

export default function Page() {
  return <KitPartsPage />;
}
