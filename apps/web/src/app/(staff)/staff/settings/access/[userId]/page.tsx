import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PersonAccess } from '../../../../../../components/access/person-access';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('access.record');
  return { title: t('title') };
}

export default async function Page({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;
  return <PersonAccess userId={userId} />;
}
