'use client';

import { Button, Card, ProgressBar, Skeleton, formatDate } from '@solarhr/ui';
import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { failedToLoad } from '../../lib/load-error-kind';
import { trpc } from '../../trpc/client';
import { JoiningEntry } from '../joining/entry';
import { LoadError } from '../load-error';
import { loose, ONBOARDING_PATHS, useT, type CandidateCase } from './hooks';

/**
 * The candidate's home on a phone: who they are joining and as what, the joining date with how far the
 * formalities are, and the one next step. Someone with neither formalities nor a joining is told that
 * nothing is needed from them yet.
 */
export function CandidateHome() {
  const greeting = useTranslations('auth.landing');
  const t = useT('entry');
  const tw = loose(useTranslations('joining.welcome' as never));
  const formalities = trpc.onboarding.candidate.case.useQuery(undefined, { retry: false });
  const joining = trpc.joining.me.welcome.useQuery(undefined, { retry: false });
  const view = formalities.data;
  const joiner = joining.data?.joiner;
  const first = joiner?.name.split(' ')[0];
  const loading = formalities.isLoading || joining.isLoading;
  // A failed load is not "nothing to do": it says so, with a retry.
  const failed = [formalities, joining].find((query) => failedToLoad(query));
  let about = greeting('candidateBody');
  if (view)
    about = view.positionTitle
      ? t('roleAt', { position: view.positionTitle, company: view.companyName })
      : view.companyName;
  else if (joiner)
    about = tw('role', { position: joiner.positionTitle, department: joiner.departmentName });
  return (
    <div className="flex flex-col gap-8" aria-busy={loading || undefined}>
      <header className="flex flex-col gap-2">
        <h1 className="text-display">
          {first ? tw('hello', { name: first }) : greeting('candidateTitle')}
        </h1>
        {loading ? (
          <Skeleton className="h-[24px] w-3/4" rounded="xs" />
        ) : (
          (view || joiner || !failed) && <p className="text-body text-text-2">{about}</p>
        )}
      </header>
      {failed && <LoadError query={failed} />}
      {formalities.isLoading && <Skeleton className="h-[280px] w-full" rounded="card" />}
      <OnboardingEntry />
      <JoiningEntry />
    </div>
  );
}

/**
 * A card that leads a candidate with joining formalities to them: on the portal home and, `compact`, under
 * an accepted offer. It shows nothing for someone who has no case (the server says "none"), so it is safe
 * to place anywhere.
 */
export function OnboardingEntry({ compact = false }: { compact?: boolean }) {
  const t = useT('entry');
  const query = trpc.onboarding.candidate.case.useQuery(undefined, { retry: false });
  const view = query.data;
  if (!view) return null;
  if (!compact) return <FormalitiesCard view={view} />;
  const verified = view.status === 'verified';
  return (
    <Card className="flex flex-col gap-3" data-testid="onboarding-entry">
      <div>
        <h2 className="text-headline">{verified ? t('doneTitle') : t('title')}</h2>
        <p className="mt-1 text-callout text-text-2">
          {verified
            ? t('doneBody')
            : t('body', { done: view.progress.done, total: view.progress.total })}
        </p>
      </div>
      <Button
        asChild
        variant={verified ? 'secondary' : 'primary'}
        trailing={<ArrowRight aria-hidden="true" />}
        className="self-start"
      >
        <Link href={ONBOARDING_PATHS.candidate} data-testid="entry-link">
          {verified ? t('open') : t('go')}
        </Link>
      </Button>
    </Card>
  );
}

/** The home's one panel: the joining date, the formalities' progress, the next step. */
function FormalitiesCard({ view }: { view: CandidateCase }) {
  const t = useT('entry');
  const tc = useT('candidate');
  const verified = view.status === 'verified';
  // Everything is sent: there is nothing to continue, only to look at.
  const waiting = verified || view.status === 'in_review';
  const { done, total } = view.progress;
  return (
    <Card className="flex flex-col gap-6" data-testid="onboarding-entry">
      <div>
        <p className="num text-title-2">{tc('joining', { date: formatDate(view.joiningDate) })}</p>
        <p className="mt-0.5 text-body text-text-2">
          {view.daysToJoining > 0
            ? tc('daysLeft', { count: view.daysToJoining })
            : tc('joiningNow')}
        </p>
      </div>
      <div className="flex flex-col gap-3">
        <h2 className="text-headline">{verified ? t('doneTitle') : t('title')}</h2>
        {!verified && <ProgressBar value={total === 0 ? 0 : done / total} label={t('progress')} />}
        <p className="text-body text-text-2">
          {verified
            ? t('doneBody')
            : view.status === 'in_review'
              ? tc('inReviewBody')
              : t('body', { done, total })}
        </p>
      </div>
      <Button asChild variant={waiting ? 'secondary' : 'primary'} className="w-full">
        <Link href={ONBOARDING_PATHS.candidate} data-testid="entry-link">
          {waiting ? t('open') : done === 0 ? t('start') : t('continue')}
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    </Card>
  );
}
