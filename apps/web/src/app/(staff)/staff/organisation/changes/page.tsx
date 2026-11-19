import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ChangesPage } from '../../../../../components/org/changes-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.nav');
  return { title: t('changes') };
}

export default function Page() {
  return <ChangesPage />;
}
