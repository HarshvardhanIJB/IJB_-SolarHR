import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MyLeave } from '../../../../components/leave/my-leave';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave.me');
  return { title: t('title') };
}

export default function Page() {
  return <MyLeave />;
}
