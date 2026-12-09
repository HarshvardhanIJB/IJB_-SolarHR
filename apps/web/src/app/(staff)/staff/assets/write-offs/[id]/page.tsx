import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { WriteOffPage } from '../../../../../../components/assets/write-off-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('assets.meta');
  return { title: t('writeOff') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WriteOffPage writeOffId={id} />;
}
