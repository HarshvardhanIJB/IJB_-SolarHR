import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { TwoFactorChallenge } from '../../../../components/auth/two-factor-challenge';
import { safeNextPath } from '../../../../lib/route-access';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.twoFactor');
  return { title: t('title') };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const safe = safeNextPath(next, '');
  return <TwoFactorChallenge next={safe || null} />;
}
