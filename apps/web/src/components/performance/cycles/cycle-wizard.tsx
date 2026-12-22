'use client';

import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DescriptionList,
  PageSkeleton,
  Stepper,
  WizardPage,
  toast,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useDay, useErrorText } from '../hooks';
import { BasicsStep } from './basics-step';
import { cycleProblem, EMPTY_FORM, formOf, inputOf, useOrgToday, type CycleForm } from './model';
import { PopulationStep } from './population-step';
import { ReviewStep } from './review-step';
import { TemplatesStep } from './templates-step';

/*
 * TESTIDS: cycle-wizard, wizard-basics, wizard-population, wizard-templates, wizard-review,
 * wizard-back, wizard-continue, wizard-open, cycle-summary, cycle-name, cycle-<date field>,
 * suggest-dates, population-preview, preview-count, add-template, template-card, template-editor,
 * save-template
 */

const STEPS = ['basics', 'population', 'templates', 'review'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Sets up a review cycle in four steps: basics and dates, who is in, templates, then review and
 * open. The draft is saved on the server as soon as step 1 is done, so leaving does not lose it
 * (`?cycle=<id>` resumes it); opening is a separate, confirmed act.
 */
export function CycleWizard() {
  const t = useTranslations('performanceCycles.wizard');
  const review = useTranslations('performanceCycles.review');
  const errors = useTranslations('performance.errors');
  const errorText = useErrorText();
  const day = useDay();
  const router = useRouter();
  const params = useSearchParams();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const existing = params.get('cycle') ?? undefined;

  const [cycleId, setCycleId] = useState<string | undefined>(existing);
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [form, setForm] = useState<CycleForm>(EMPTY_FORM);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingTemplate, setEditingTemplate] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const hydrated = useRef(false);

  const cycle = trpc.performance.cycles.get.useQuery(
    { id: cycleId ?? '' },
    { enabled: Boolean(cycleId), retry: false, refetchOnWindowFocus: false },
  );
  const options = trpc.performance.cycles.options.useQuery(undefined, {
    retry: false,
    staleTime: 300_000,
    refetchOnWindowFocus: false,
  });
  const cutoffReady = DAY.test(form.cutoffDate);
  const preview = trpc.performance.cycles.preview.useQuery(
    {
      cutoffDate: form.cutoffDate,
      filter: form.filter,
      ...(cycleId ? { cycleId } : {}),
    },
    {
      enabled: Boolean(cycleId) && cutoffReady && step >= 1,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );

  useEffect(() => {
    if (cycle.data && !hydrated.current) {
      hydrated.current = true;
      setForm(formOf(cycle.data));
    }
  }, [cycle.data]);

  const go = (to: number) => {
    setDirection(to > step ? 1 : -1);
    setStep(to);
    setError(null);
    setTried(false);
    setEditingTemplate(false);
  };

  const create = trpc.performance.cycles.create.useMutation();
  const update = trpc.performance.cycles.update.useMutation();
  const open = trpc.performance.cycles.open.useMutation();
  const busy = create.isPending || update.isPending;

  const problem = cycleProblem(form);
  const refreshCycle = () => {
    if (cycleId) void utils.performance.cycles.get.invalidate({ id: cycleId });
    void utils.performance.cycles.preview.invalidate();
  };

  const saveBasics = () => {
    setTried(true);
    if (problem) return;
    setError(null);
    if (cycleId) {
      update.mutate(
        { id: cycleId, cycle: inputOf(form) },
        {
          onSuccess: () => {
            refreshCycle();
            go(1);
          },
          onError: (e) => setError(errorText(e)),
        },
      );
    } else {
      create.mutate(inputOf(form), {
        onSuccess: (view) => {
          hydrated.current = true;
          setCycleId(view.id);
          router.replace(`/staff/performance/cycles/new?cycle=${view.id}`);
          void utils.performance.cycles.list.invalidate();
          go(1);
        },
        onError: (e) => setError(errorText(e)),
      });
    }
  };

  const saveFilter = () => {
    if (!cycleId) return;
    setError(null);
    update.mutate(
      { id: cycleId, cycle: inputOf(form) },
      {
        onSuccess: () => {
          refreshCycle();
          go(2);
        },
        onError: (e) => setError(errorText(e)),
      },
    );
  };

  const openCycle = () => {
    if (!cycleId) return;
    setError(null);
    open.mutate(
      { id: cycleId },
      {
        onSuccess: (view) => {
          toast({ title: review('opened'), tone: 'positive' });
          void utils.performance.cycles.list.invalidate();
          router.push(`/staff/performance/cycles/${view.id}`);
        },
        onError: (e) => setError(errorText(e)),
      },
    );
  };

  if (existing && cycle.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (existing && cycle.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={cycle} title={errorText(cycle.error)} />
      </div>
    );
  }
  if (cycle.data && cycle.data.status !== 'draft') {
    return (
      <div className="flex flex-col items-start gap-4 p-6" data-testid="cycle-wizard">
        <Banner tone="info" title={t('notDraft')} />
        <Button asChild variant="primary">
          <Link href={`/staff/performance/cycles/${cycle.data.id}`}>{t('openRecord')}</Link>
        </Button>
      </div>
    );
  }

  const templates = cycle.data?.templates ?? [];
  const previewData = preview.data;
  const blocked =
    !previewData ||
    previewData.count === 0 ||
    previewData.withoutTemplate > 0 ||
    templates.length === 0;
  const stepDefs = [
    { id: 'basics', label: t('stepBasics') },
    { id: 'population', label: t('stepPopulation') },
    { id: 'templates', label: t('stepTemplates') },
    { id: 'review', label: t('stepReview') },
  ];

  return (
    <div data-testid="cycle-wizard">
      <WizardPage
        header={{
          title: existing ? t('titleResume') : t('title'),
          subtitle: t('subtitle'),
          back: { href: '/staff/performance/cycles', label: t('backToList') },
        }}
        stepper={
          <Stepper
            label={t('stepperLabel')}
            steps={stepDefs}
            current={step}
            {...(cycleId && !busy ? { onStepClick: go } : {})}
          />
        }
        stepKey={STEPS[step] ?? 'basics'}
        direction={direction}
        summary={
          <Card padding="md" data-testid="cycle-summary">
            <h2 className="text-headline">{t('summaryTitle')}</h2>
            <div className="mt-3">
              <DescriptionList
                items={[
                  { label: t('summaryName'), value: form.name.trim() || t('notSet') },
                  {
                    label: t('summaryPeriod'),
                    value:
                      form.periodStart && form.periodEnd
                        ? t('period', { start: day(form.periodStart), end: day(form.periodEnd) })
                        : t('notSet'),
                  },
                  {
                    label: t('summaryCutoff'),
                    value: form.cutoffDate ? day(form.cutoffDate) : t('notSet'),
                  },
                  {
                    label: t('summaryPopulation'),
                    value: (
                      <span className="num" data-testid="summary-population">
                        {previewData ? previewData.count : t('notSet')}
                      </span>
                    ),
                  },
                  {
                    label: t('summaryNoManager'),
                    value: (
                      <span className="num">{previewData ? previewData.withoutManager : '—'}</span>
                    ),
                  },
                  {
                    label: t('summaryTemplates'),
                    value: <span className="num">{templates.length}</span>,
                  },
                ]}
              />
            </div>
            {cycleId && <p className="mt-3 text-caption text-text-2">{t('draftSaved')}</p>}
          </Card>
        }
        footer={
          <>
            <Button
              variant="ghost"
              leading={<ArrowLeft />}
              disabled={step === 0 || busy || open.isPending}
              onClick={() => go(step - 1)}
              data-testid="wizard-back"
            >
              {t('back')}
            </Button>
            {step === 0 && (
              <Button
                variant="primary"
                trailing={<ArrowRight />}
                loading={busy}
                onClick={saveBasics}
                data-testid="wizard-continue"
              >
                {t('continue')}
              </Button>
            )}
            {step === 1 && (
              <Button
                variant="primary"
                trailing={<ArrowRight />}
                loading={busy}
                disabled={!cutoffReady}
                onClick={saveFilter}
                data-testid="wizard-continue"
              >
                {t('continue')}
              </Button>
            )}
            {step === 2 && (
              <Button
                variant="primary"
                trailing={<ArrowRight />}
                disabled={editingTemplate || templates.length === 0}
                onClick={() => go(3)}
                data-testid="wizard-continue"
              >
                {t('continue')}
              </Button>
            )}
            {step === 3 && (
              <Button
                variant="primary"
                leading={<Check />}
                disabled={blocked}
                loading={open.isPending}
                onClick={() => setConfirmOpen(true)}
                data-testid="wizard-open"
              >
                {review('open')}
              </Button>
            )}
          </>
        }
      >
        <>
          {error && (
            <div className="mb-4">
              <Banner tone="negative" title={error} />
            </div>
          )}
          {step === 0 && tried && problem && (
            <div className="mb-4">
              <Banner tone="warning" title={errors(problem)} />
            </div>
          )}
          {(cycle.isError || options.isError || preview.isError) && (
            <div className="mb-4 flex flex-col gap-3">
              {cycle.isError && <LoadError query={cycle} title={errorText(cycle.error)} />}
              {options.isError && <LoadError query={options} title={errorText(options.error)} />}
              {preview.isError && <LoadError query={preview} title={errorText(preview.error)} />}
            </div>
          )}
          {step === 0 && <BasicsStep form={form} onChange={setForm} today={today} busy={busy} />}
          {step === 1 && (
            <PopulationStep
              form={form}
              onChange={setForm}
              options={options.data}
              preview={previewData}
              cutoffReady={cutoffReady}
              fetching={preview.isFetching}
            />
          )}
          {step === 2 && cycleId && (
            <TemplatesStep
              cycleId={cycleId}
              templates={templates}
              options={options.data}
              onChanged={refreshCycle}
              onEditing={setEditingTemplate}
            />
          )}
          {step === 3 && (
            <ReviewStep
              form={form}
              preview={previewData}
              templates={templates}
              options={options.data}
            />
          )}
        </>
      </WizardPage>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={review('confirmTitle')}
        description={review('confirmText', {
          count: previewData?.count ?? 0,
          date: day(form.cutoffDate),
        })}
        confirmLabel={review('confirmButton')}
        onConfirm={openCycle}
      />
    </div>
  );
}
