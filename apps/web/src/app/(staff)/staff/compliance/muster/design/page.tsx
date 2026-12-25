import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MusterDesignPage } from '../../../../../../components/statutory/muster-design-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('statutory.musterDesign');
  return { title: t('title') };
}

export default function Page() {
  return <MusterDesignPage />;
}
