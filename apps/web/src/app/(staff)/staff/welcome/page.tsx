import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StaffWelcome } from '../../../../components/joining/welcome-staff';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('welcome') };
}

export default function Page() {
  return <StaffWelcome />;
}
