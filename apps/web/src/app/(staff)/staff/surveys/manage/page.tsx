import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ManageSurveysPage } from '../../../../../components/engagement/manage-surveys-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('engagement');
  return { title: t('manage.meta') };
}

export default function Page() {
  return <ManageSurveysPage />;
}
