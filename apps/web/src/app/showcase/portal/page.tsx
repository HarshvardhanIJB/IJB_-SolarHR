import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PortalScreen } from '../../../components/showcase/screens/portal';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('showcase.screens');
  return { title: t('portal') };
}

export default function Page() {
  return <PortalScreen />;
}
