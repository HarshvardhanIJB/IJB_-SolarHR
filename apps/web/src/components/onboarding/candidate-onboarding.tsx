'use client';

import {
  Banner,
  Button,
  Card,
  CheckDraw,
  EmptyState,
  ProgressBar,
  Skeleton,
  cn,
  formatDate,
} from '@solarhr/ui';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Circle,
  CircleDashed,
  RotateCcw,
  Send,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { BackLink } from '../careers/back-link';
import { LoadError } from '../load-error';
import { trpc } from '../../trpc/client';
import { StatusBadge } from './fields';
import { KIT_PATHS } from './kit-shared';
import { failedToLoad } from '../../lib/load-error-kind';
import { FlowProvider, useCandidateFlow } from './flow';
import { ONBOARDING_PATHS, useT, type CandidateCase, type StepKey } from './hooks';
import { StepSections } from './steps';

type StepView = CandidateCase['steps'][number];

const STEP_ORDER: StepKey[] = [
  'about',
  'contact',
  'family',
  'background',
  'documents',
  'identity',
  'declarations',
  'statutory',
  'tax',
  'insurance',
  'review',
];

/**
 * The candidate's joining formalities on a phone: a list of steps with progress, one step at a time, each
 * saved as it goes. They can leave and come back to where they were; nothing is lost and nothing scrolls
 * sideways. Only the candidate the case belongs to can open it.
 */
export function CandidateOnboardingPage() {
  const t = useT('candidate');
  const query = trpc.onboarding.candidate.case.useQuery(undefined, { retry: false });
  if (query.isLoading) {
    return (
      <div className="flex flex-col gap-8" data-testid="onboarding-loading">
        <Skeleton className="h-[38px] w-2/3" />
        <Skeleton className="h-[260px] w-full" rounded="card" />
        <Skeleton className="h-[640px] w-full" rounded="card" />
      </div>
    );
  }
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(query)) return <LoadError query={query} />;
  if (query.isLoadingError || !query.data) {
    return (
      <EmptyState
        as="h2"
        illustration={false}
        title={t('noneTitle')}
        description={t('noneBody')}
        action={
          <Button asChild>
            <Link href="/candidate">{t('backHome')}</Link>
          </Button>
        }
      />
    );
  }
  // A refresh that failed keeps the page on screen, with the error above it.
  return (
    <>
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} />
        </div>
      )}
      <Flow view={query.data} />
    </>
  );
}

/**
 * A way to the company's own forms, only where the company has defined them. The count is on their page.
 * On a step it is one quiet row under the step.
 */
function CompanyFormsLink({ row = false }: { row?: boolean }) {
  const t = useT('kit.candidate');
  const kit = trpc.joiningKit.candidate.get.useQuery(undefined, { retry: false });
  if (!kit.data?.configured) return null;
  if (row) {
    return (
      <div className="border-t border-border" data-testid="kit-link">
        <Link
          href={KIT_PATHS.candidate}
          className="flex min-h-[52px] items-center justify-between gap-3 py-3 text-body hover:bg-row-hover"
        >
          <span className="min-w-0 break-words">{t('openForms')}</span>
          <ChevronRight aria-hidden="true" className="size-[20px] shrink-0 text-text-2" />
        </Link>
      </div>
    );
  }
  const { done, total } = kit.data.progress;
  return (
    <section
      className="flex flex-col items-start gap-3 border-t border-border pt-8"
      data-testid="kit-link"
    >
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="mt-1 text-body text-text-2">
          {total > 0 && done === total ? t('entryDone') : t('entryBody')}
        </p>
      </div>
      <Button asChild variant="secondary">
        <Link href={KIT_PATHS.candidate}>{t('openForms')}</Link>
      </Button>
    </section>
  );
}

function Flow({ view }: { view: CandidateCase }) {
  const api = useCandidateFlow(view);
  return (
    <FlowProvider api={api}>
      <Steps view={view} />
    </FlowProvider>
  );
}

function Steps({ view }: { view: CandidateCase }) {
  const t = useT('candidate');
  const ts = useT('steps');
  const router = useRouter();
  const params = useSearchParams();
  const wanted = params.get('step') as StepKey | null;
  const step = STEP_ORDER.includes(wanted as StepKey) ? (wanted as StepKey) : null;
  const go = (next: StepKey | null) =>
    router.push(next ? ONBOARDING_PATHS.step(next) : ONBOARDING_PATHS.candidate);

  // A new step starts at the top.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [step]);

  const current = step ? view.steps.find((s) => s.key === step) : null;
  const index = step ? STEP_ORDER.indexOf(step) : -1;
  const prev = index > 0 ? STEP_ORDER[index - 1]! : null;
  const next = index >= 0 && index < STEP_ORDER.length - 1 ? STEP_ORDER[index + 1]! : null;

  if (!step || !current) return <Overview view={view} go={go} />;

  return (
    <div className="flex flex-col gap-8 pb-8" data-testid={`onboarding-step-${step}`}>
      <div className="-mb-4 flex items-center justify-between gap-4">
        <BackLink href={ONBOARDING_PATHS.candidate} testId="back-to-overview">
          {t('overview')}
        </BackLink>
        <p className="num shrink-0 text-callout text-text-2">
          {t('stepOf', { n: index + 1, total: STEP_ORDER.length })}
        </p>
      </div>
      <header className="flex flex-col gap-2">
        <h1 className="text-title-1 md:text-display" data-testid="step-title">
          {ts(`${step}.title`)}
        </h1>
        <p className="text-body text-text-2">{ts(`${step}.why`)}</p>
      </header>
      {step === 'review' ? (
        <Review view={view} go={go} />
      ) : (
        <StepSections step={current} waitingForAnswers={view.waitingForAnswers} />
      )}
      {/* Quiet: the step's own "send" is the primary action. */}
      <nav
        aria-label={t('stepsLabel')}
        className="flex items-center justify-between gap-3 border-t border-border pt-6"
      >
        {prev ? (
          <Button
            variant="ghost"
            leading={<ArrowLeft aria-hidden="true" />}
            onClick={() => go(prev)}
          >
            {t('previous')}
          </Button>
        ) : (
          <span />
        )}
        {next && (
          <Button
            variant="secondary"
            trailing={<ArrowRight aria-hidden="true" />}
            onClick={() => go(next)}
            data-testid="next-step"
          >
            {t('next')}
          </Button>
        )}
      </nav>
      <CompanyFormsLink row />
    </div>
  );
}

/**
 * Where the joiner stands: the joining date, how much is done and the one next step; then the steps in
 * order, each with its state; then the company's own forms.
 */
function Overview({ view, go }: { view: CandidateCase; go: (s: StepKey) => void }) {
  const t = useT('candidate');
  const te = useT('entry');
  const verified = view.status === 'verified';
  const waiting = view.status === 'in_review';
  const { done, total } = view.progress;
  return (
    <div
      className="flex flex-col gap-8 pb-8"
      data-testid="onboarding-overview"
      data-status={view.status}
    >
      <div className="flex flex-col gap-2">
        <BackLink href="/candidate">{t('backHome')}</BackLink>
        <header className="flex flex-col gap-2">
          <h1 className="text-title-1 md:text-display">{t('title')}</h1>
          <p className="text-body text-text-2">
            {view.positionTitle
              ? te('roleAt', { position: view.positionTitle, company: view.companyName })
              : view.companyName}
          </p>
        </header>
      </div>
      <Card className="flex flex-col gap-6">
        <div>
          <p className="num text-title-2">{t('joining', { date: formatDate(view.joiningDate) })}</p>
          <p className="mt-0.5 text-body text-text-2" data-testid="days-left">
            {view.daysToJoining > 0
              ? t('daysLeft', { count: view.daysToJoining })
              : t('joiningNow')}
          </p>
        </div>
        {verified ? (
          <div className="flex items-center gap-3" data-testid="onboarding-verified">
            <CheckDraw size={40} />
            <p className="text-body">{t('verified')}</p>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-3">
              <ProgressBar value={total === 0 ? 0 : done / total} label={te('progress')} />
              <p className="num text-body">{t('doneOf', { done, total })}</p>
              {waiting && (
                <div>
                  <h2 className="text-headline">{t('inReviewTitle')}</h2>
                  <p className="mt-1 text-body text-text-2">{t('inReviewBody')}</p>
                </div>
              )}
            </div>
            <Button
              variant={waiting ? 'secondary' : 'primary'}
              size="lg"
              className="w-full"
              trailing={<ArrowRight aria-hidden="true" />}
              onClick={() => go(view.nextStep)}
              data-testid="continue"
            >
              {waiting ? t('seeSent') : done === 0 ? t('start') : t('continue')}
            </Button>
          </>
        )}
      </Card>
      {view.reopenReason && view.steps.some((s) => s.status === 'needs_attention') && (
        <Banner tone="warning" title={t('reopenedTitle')}>
          <span data-testid="reopen-reason">{view.reopenReason}</span>
        </Banner>
      )}
      <section className="flex flex-col gap-3" aria-labelledby="onboarding-steps">
        <h2 id="onboarding-steps" className="text-title-2">
          {t('stepsLabel')}
        </h2>
        <StepList view={view} go={go} />
        <p className="text-callout text-text-2">{t('privacy')}</p>
      </section>
      <CompanyFormsLink />
    </div>
  );
}

const stepIcon = {
  not_started: Circle,
  in_progress: CircleDashed,
  submitted: Send,
  done: Check,
  needs_attention: RotateCcw,
} as const;

/** The steps as rows, numbered in the order they are filled in; each says where it stands and opens. */
function StepList({ view, go }: { view: CandidateCase; go: (s: StepKey) => void }) {
  const t = useT('candidate');
  return (
    <ol
      className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface"
      aria-label={t('stepsLabel')}
    >
      {view.steps
        .filter((s) => s.key !== 'review')
        .map((s) => (
          <li key={s.key}>
            <StepRow step={s} onOpen={() => go(s.key)} />
          </li>
        ))}
    </ol>
  );
}

function StepRow({ step, onOpen }: { step: StepView; onOpen: () => void }) {
  const t = useT('candidate');
  const ts = useT('steps');
  const Icon = stepIcon[step.status];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-[60px] w-full items-center gap-3 px-4 py-3 text-left hover:bg-row-hover focus-visible:outline-offset-[-2px]"
      data-testid={`step-${step.key}`}
      data-status={step.status}
    >
      <span aria-hidden="true" className="num w-[20px] shrink-0 text-body text-text-2">
        {STEP_ORDER.indexOf(step.key) + 1}
      </span>
      <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <span className="min-w-0 break-words text-body font-medium">{ts(`${step.key}.title`)}</span>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 text-callout [&_svg]:size-[16px]',
            step.status === 'done'
              ? 'text-positive-ink'
              : step.status === 'needs_attention'
                ? 'font-medium text-warning-ink'
                : 'text-text-2',
          )}
        >
          <Icon aria-hidden="true" />
          {t(`stepStatus.${step.status}`)}
        </span>
      </span>
      <ChevronRight aria-hidden="true" className="size-[20px] shrink-0 text-text-2" />
    </button>
  );
}

function Review({ view, go }: { view: CandidateCase; go: (s: StepKey) => void }) {
  const t = useT('candidate');
  const items = view.steps.flatMap((s) => s.items.map((i) => ({ ...i, step: s.key })));
  const open = items.filter(
    (i) =>
      i.mandatory &&
      (i.status === 'not_started' || i.status === 'in_progress' || i.status === 'rejected'),
  );
  const documents = items.filter((i) => i.kind === 'document');
  return (
    <div className="flex flex-col gap-8" data-testid="onboarding-review">
      {open.length === 0 ? (
        <div className="flex items-start gap-2">
          <Check aria-hidden="true" className="mt-[2px] size-[20px] shrink-0 text-positive" />
          <div>
            <h2 className="text-headline">{t('allSentTitle')}</h2>
            <p className="mt-1 text-body text-text-2">
              {view.status === 'verified' ? t('verified') : t('allSentBody')}
            </p>
          </div>
        </div>
      ) : (
        <Banner tone="warning" title={t('stillOpenTitle', { count: open.length })}>
          {t('stillOpenBody')}
        </Banner>
      )}
      <StepList view={view} go={go} />
      {documents.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="review-documents">
          <h2 id="review-documents" className="text-title-2">
            {t('itemsLabel')}
          </h2>
          <ul className="divide-y divide-border border-y border-border">
            {documents.map((i) => (
              <li key={i.key} className="flex items-center justify-between gap-3 py-3">
                <span className="min-w-0 break-words text-body">{i.label}</span>
                <StatusBadge status={i.status} own />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
