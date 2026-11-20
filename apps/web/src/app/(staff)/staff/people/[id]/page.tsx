import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PersonRecord } from '../../../../../components/people/person-record';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('people.nav');
  return { title: t('person') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PersonRecord personId={id} />;
}
