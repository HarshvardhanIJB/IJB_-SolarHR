import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CandidateSignInFlow } from '../../../../components/auth/candidate-sign-in-flow';
import { safeNextPath } from '../../../../lib/route-access';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.candidate');
  return { title: t('title') };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const safe = safeNextPath(next, '');
  return <CandidateSignInFlow next={safe || null} />;
}
