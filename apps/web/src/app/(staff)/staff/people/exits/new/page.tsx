import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { NewExitPage } from '../../../../../../components/offboarding/new-exit-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('offboarding.meta');
  return { title: t('new') };
}

type Params = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

export default async function Page({ searchParams }: { searchParams: Params }) {
  const q = await searchParams;
  const props = {
    proposalId: one(q.proposal),
    personId: one(q.person),
    reason: one(q.reason),
    lastDay: one(q.last),
  };
  return (
    <NewExitPage
      {...Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined))}
    />
  );
}
