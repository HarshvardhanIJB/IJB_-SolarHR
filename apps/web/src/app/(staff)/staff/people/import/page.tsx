import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PeopleImportHub } from '../../../../../components/people/people-import';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('people.nav');
  return { title: t('import') };
}

export default function Page() {
  return <PeopleImportHub />;
}
