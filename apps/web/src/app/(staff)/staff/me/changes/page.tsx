import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyChangesPage } from '../../../../../components/records/my-changes-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('records.meta');
  return { title: t('myChanges') };
}

export default function Page() {
  return <MyChangesPage />;
}
