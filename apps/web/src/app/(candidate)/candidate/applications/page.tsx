import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyApplications } from '../../../../components/careers/my-applications';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.careers.mine');
  return { title: t('title') };
}

export default function Page() {
  return <MyApplications />;
}
