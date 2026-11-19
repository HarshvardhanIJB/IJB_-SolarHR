import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TwoFactorSetup } from '../../../../components/auth/two-factor-setup';
import { getServerSession } from '../../../../lib/server-session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.setup');
  return { title: t('title') };
}

export default async function Page() {
  const session = await getServerSession();
  if (session?.twoFactorEnabled) redirect('/staff/account/security');
  return <TwoFactorSetup required next="/staff" />;
}
