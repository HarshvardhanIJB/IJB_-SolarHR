import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { KitDesignerPage } from '../../../../../../components/onboarding/kit-designer';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding.kit.designer');
  return { title: t('pageTitle') };
}

export default function Page() {
  return <KitDesignerPage />;
}
