import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StaffSignInForm } from '../../../../components/auth/staff-sign-in-form';
import { safeNextPath } from '../../../../lib/route-access';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.staffSignIn');
  return { title: t('title') };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const safe = safeNextPath(next, '');
  return <StaffSignInForm next={safe || null} />;
}
