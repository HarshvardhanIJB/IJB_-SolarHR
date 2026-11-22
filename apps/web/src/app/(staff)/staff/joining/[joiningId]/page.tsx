import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { JoinerRecordPage } from '../../../../../components/joining/joiner-record';

// The title never carries a name or a number.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('joiner') };
}

export default async function Page({ params }: { params: Promise<{ joiningId: string }> }) {
  const { joiningId } = await params;
  return <JoinerRecordPage joiningId={joiningId} />;
}
