'use client';

import { Banner, Card, EmptyState, Field, Page, PageHeader, Select, Skeleton } from '@solarhr/ui';
import { useState, type ReactNode } from 'react';
import { LoadError } from '../load-error';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { useOrgToday } from '../org-today';
import { FlowProvider, useAssistedFlow } from './flow';
import { ONBOARDING_PATHS, useT, type DeskCase, type CandidateCase } from './hooks';
import { StepSections } from './steps';

/**
 * HR fills a case on the candidate's behalf (ONB-14). The same sections, the same server rules: what HR
 * types is marked as entered by HR, and a different person has to accept it. Declarations are still
 * signed by the candidate; where that is not possible HR files the form signed on paper.
 */
export function AssistPage({ caseId }: { caseId: string }) {
  const t = useT('assist');
  const query = trpc.onboarding.case.useQuery({ caseId }, { retry: false });
  if (query.isLoading) {
    return (
      <Page>
        <Skeleton className="mb-6 h-10 w-1/2" />
        <Skeleton className="h-96 w-full" rounded="card" />
      </Page>
    );
  }
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  if (query.isLoadingError || !query.data) {
    return (
      <Page>
        <Card>
          <EmptyState illustration="inbox" title={t('loadFailed')} description="" />
        </Card>
      </Page>
    );
  }
  // A refresh that failed keeps the case on screen, with the error above it.
  const failed = query.isError ? <LoadError query={query} title={t('loadFailed')} /> : null;
  return <Assist view={query.data} caseId={caseId} failed={failed} />;
}

function Assist({ view, caseId, failed }: { view: DeskCase; caseId: string; failed: ReactNode }) {
  const t = useT('assist');
  const ts = useT('steps');
  const today = useOrgToday();
  const api = useAssistedFlow(caseId, today);
  const steps = view.steps as CandidateCase['steps'];
  const [stepKey, setStepKey] = useState(steps[0]?.key ?? 'about');
  const step = steps.find((s) => s.key === stepKey) ?? steps[0];
  return (
    <Page width="reading">
      {failed}
      <PageHeader
        back={{ href: ONBOARDING_PATHS.case(caseId), label: t('back') }}
        title={t('title', { name: view.summary.candidateName })}
        subtitle={t('subtitle')}
      />
      <Banner tone="warning" title={t('bannerTitle')} className="mb-6">
        {t('bannerBody')}
      </Banner>
      <div className="mb-6">
        <Field label={t('step')}>
          <Select
            value={stepKey}
            onValueChange={(v) => setStepKey(v as typeof stepKey)}
            options={steps.map((s) => ({ value: s.key, label: ts(`${s.key}.title`) }))}
            className="h-12"
          />
        </Field>
      </div>
      <FlowProvider api={api}>
        <div className="flex flex-col gap-5" data-testid="assist-steps">
          {step && <StepSections step={step} waitingForAnswers={view.caseInfo.firstJob === null} />}
        </div>
      </FlowProvider>
    </Page>
  );
}
