'use client';

import {
  Banner,
  Button,
  Card,
  CheckDraw,
  EmptyState,
  FadeRise,
  ProgressRing,
  Skeleton,
  SolarBloom,
  formatDate,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Check, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { LoadError } from '../load-error';
import { trpc } from '../../trpc/client';
import { KIT_PATHS } from './kit-shared';
import { failedToLoad } from '../../lib/load-error-kind';
import { FlowProvider, useCandidateFlow } from './flow';
import { itemTone, ONBOARDING_PATHS, useT, type CandidateCase, type StepKey } from './hooks';
import { StepSections } from './steps';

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
      <div className="flex flex-col gap-4" data-testid="onboarding-loading">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-48 w-full" rounded="card" />
        <Skeleton className="h-64 w-full" rounded="card" />
      </div>
    );
  }
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(query)) return <LoadError query={query} />;
  if (query.isLoadingError || !query.data) {
    return (
      <Card>
        <EmptyState illustration="inbox" title={t('noneTitle')} description={t('noneBody')} />
      </Card>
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
      <CompanyFormsLink />
      <Flow view={query.data} />
    </>
  );
}

/** A way to the company's own forms, only where the company has defined them. */
function CompanyFormsLink() {
  const t = useT('kit.candidate');
  const kit = trpc.joiningKit.candidate.get.useQuery(undefined, { retry: false });
  if (!kit.data?.configured) return null;
  return (
    <Card className="mb-4 flex flex-col gap-3" data-testid="kit-link">
      <div>
        <h2 className="text-headline">{t('title')}</h2>
        <p className="mt-1 text-callout text-text-2">{t('progress', kit.data.progress)}</p>
      </div>
      <Button asChild variant="secondary">
        <Link href={KIT_PATHS.candidate}>{t('openForms')}</Link>
      </Button>
    </Card>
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

  const pct =
    view.progress.total === 0 ? 0 : Math.round((view.progress.done / view.progress.total) * 100);
  const verified = view.status === 'verified';
  const current = step ? view.steps.find((s) => s.key === step) : null;
  const index = step ? STEP_ORDER.indexOf(step) : -1;
  const prev = index > 0 ? STEP_ORDER[index - 1]! : null;
  const next = index >= 0 && index < STEP_ORDER.length - 1 ? STEP_ORDER[index + 1]! : null;

  if (!step || !current) {
    return (
      <div
        className="flex flex-col gap-6 pb-16"
        data-testid="onboarding-overview"
        data-status={view.status}
      >
        <FadeRise>
          <section className="relative overflow-hidden rounded-hero border border-border bg-surface p-5 shadow-card md:p-8">
            <SolarBloom show={verified} />
            <div className="relative flex flex-col gap-4">
              <p className="text-callout font-medium text-text-2">{view.companyName}</p>
              <h1 className="text-title-1 md:text-display">{t('title')}</h1>
              <p className="text-headline font-normal text-text-2">{view.positionTitle}</p>
              <div className="flex items-center gap-4">
                <ProgressRing value={pct / 100} size={64} stroke={6} label={t('progress')}>
                  <span className="num text-callout font-semibold" data-testid="progress-percent">
                    {pct}%
                  </span>
                </ProgressRing>
                <div>
                  <p className="text-callout text-text-2">
                    {t('joining', { date: formatDate(view.joiningDate) })}
                  </p>
                  <p className="text-body font-medium" data-testid="days-left">
                    {view.daysToJoining > 0
                      ? t('daysLeft', { count: view.daysToJoining })
                      : t('joiningNow')}
                  </p>
                </div>
              </div>
              {verified ? (
                <div className="flex items-center gap-3" data-testid="onboarding-verified">
                  <CheckDraw size={40} />
                  <p className="text-body">{t('verified')}</p>
                </div>
              ) : (
                <Button
                  variant="primary"
                  size="lg"
                  trailing={<ArrowRight aria-hidden="true" />}
                  onClick={() => go(view.nextStep)}
                  data-testid="continue"
                >
                  {view.progress.done === 0 ? t('start') : t('continue')}
                </Button>
              )}
            </div>
          </section>
        </FadeRise>
        {view.reopenReason && view.steps.some((s) => s.status === 'needs_attention') && (
          <Banner tone="warning" title={t('reopenedTitle')}>
            <span data-testid="reopen-reason">{view.reopenReason}</span>
          </Banner>
        )}
        {view.status === 'in_review' && (
          <Banner tone="info" title={t('inReviewTitle')}>
            {t('inReviewBody')}
          </Banner>
        )}
        <ol className="flex flex-col gap-2" aria-label={t('stepsLabel')}>
          {view.steps
            .filter((s) => s.key !== 'review')
            .map((s) => (
              <li key={s.key}>
                <button
                  type="button"
                  onClick={() => go(s.key)}
                  className="flex min-h-14 w-full items-center gap-3 rounded-card border border-border bg-surface p-3 text-left outline-none hover:bg-hover focus-visible:ring-3 focus-visible:ring-accent-soft"
                  data-testid={`step-${s.key}`}
                  data-status={s.status}
                >
                  <span
                    className={`grid size-8 shrink-0 place-items-center rounded-full ${s.status === 'done' ? 'bg-positive-soft text-positive-ink' : s.status === 'needs_attention' ? 'bg-warning-soft text-warning-ink' : 'bg-surface-2 text-text-2'}`}
                  >
                    {s.status === 'done' ? (
                      <Check aria-hidden="true" className="size-4" />
                    ) : (
                      <span className="num text-caption">{STEP_ORDER.indexOf(s.key) + 1}</span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">
                      {ts(`${s.key}.title`)}
                    </span>
                    <span className="block truncate text-caption text-text-2">
                      {ts(`status.${s.status}`)}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-text-2" />
                </button>
              </li>
            ))}
        </ol>
        <p className="text-caption text-text-2">{t('privacy')}</p>
        <Link href="/candidate" className="self-start text-callout text-accent hover:underline">
          {t('backHome')}
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 pb-24" data-testid={`onboarding-step-${step}`}>
      <button
        type="button"
        onClick={() => go(null)}
        className="-ml-1 inline-flex items-center gap-0.5 self-start rounded-control px-1 text-callout text-accent hover:underline"
        data-testid="back-to-overview"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t('overview')}
      </button>
      <FadeRise key={step}>
        <div className="flex flex-col gap-1">
          <p className="text-callout text-text-2">
            {t('stepOf', { n: index + 1, total: STEP_ORDER.length })}
          </p>
          <h1 className="text-title-1" data-testid="step-title">
            {ts(`${step}.title`)}
          </h1>
          <p className="text-body text-text-2">{ts(`${step}.why`)}</p>
        </div>
      </FadeRise>
      {step === 'review' ? (
        <Review view={view} go={go} />
      ) : (
        <StepSections step={current} waitingForAnswers={view.waitingForAnswers} />
      )}
      <div className="flex items-center justify-between gap-3 pt-2">
        {prev ? (
          <Button
            variant="secondary"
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
            variant="primary"
            trailing={<ArrowRight aria-hidden="true" />}
            onClick={() => go(next)}
            data-testid="next-step"
          >
            {t('next')}
          </Button>
        )}
      </div>
    </div>
  );
}

function Review({ view, go }: { view: CandidateCase; go: (s: StepKey) => void }) {
  const t = useT('candidate');
  const ts = useT('steps');
  const tt = useT('status');
  const items = view.steps.flatMap((s) => s.items.map((i) => ({ ...i, step: s.key })));
  const open = items.filter(
    (i) =>
      i.mandatory &&
      (i.status === 'not_started' || i.status === 'in_progress' || i.status === 'rejected'),
  );
  return (
    <div className="flex flex-col gap-4" data-testid="onboarding-review">
      {open.length === 0 ? (
        <Banner tone="positive" title={t('allSentTitle')}>
          {view.status === 'verified' ? t('verified') : t('allSentBody')}
        </Banner>
      ) : (
        <Banner tone="warning" title={t('stillOpenTitle', { count: open.length })}>
          {t('stillOpenBody')}
        </Banner>
      )}
      <ul className="flex flex-col gap-2">
        {view.steps
          .filter((s) => s.key !== 'review')
          .map((s) => (
            <li
              key={s.key}
              className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface p-3"
            >
              <span className="min-w-0 truncate text-body">{ts(`${s.key}.title`)}</span>
              <Button variant="ghost" size="sm" onClick={() => go(s.key)}>
                {ts(`status.${s.status}`)}
              </Button>
            </li>
          ))}
      </ul>
      <ul className="flex flex-col gap-1" aria-label={t('itemsLabel')}>
        {items
          .filter((i) => i.kind === 'document')
          .map((i) => (
            <li key={i.key} className="flex items-center justify-between gap-3 text-callout">
              <span className="min-w-0 truncate">{i.label}</span>
              <span
                className={
                  itemTone[i.status] === 'positive'
                    ? 'shrink-0 text-caption text-positive-ink'
                    : 'shrink-0 text-caption text-text-2'
                }
              >
                {tt(i.status)}
              </span>
            </li>
          ))}
      </ul>
    </div>
  );
}
