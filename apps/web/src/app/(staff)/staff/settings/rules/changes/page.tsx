import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ChangesPage } from '../../../../../../components/rules/changes-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('rules.changes');
  return { title: t('title') };
}

export default function Page() {
  return <ChangesPage />;
}
