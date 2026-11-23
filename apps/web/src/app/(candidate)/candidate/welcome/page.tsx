import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CandidateWelcome } from '../../../../components/joining/welcome-candidate';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('joining.meta');
  return { title: t('welcome') };
}

export default function Page() {
  return <CandidateWelcome />;
}
