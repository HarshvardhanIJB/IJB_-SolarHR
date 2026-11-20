import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { OwnRecord } from '../../../../components/people/own-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('people.nav');
  return { title: t('me') };
}

export default function Page() {
  return <OwnRecord />;
}
