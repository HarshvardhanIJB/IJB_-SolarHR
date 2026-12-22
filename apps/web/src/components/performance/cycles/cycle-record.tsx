'use client';

import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  PageSkeleton,
  RecordPage,
  TabPanel,
  toast,
} from '@solarhr/ui';
import { Gavel, Pencil, Send, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useDay, useErrorText } from '../hooks';
import { DatesTab, datesKey } from './dates-tab';
import { LoadError } from '../../load-error';
import { MembersTab } from './members-tab';
import { useCycleAccess } from './model';
import { CycleStatusBadge } from './parts';
import { ProgressTab } from './progress-tab';
import { ReleaseDialog } from './release-dialog';
import { TemplateCard } from './template-card';

/*
 * TESTIDS: cycle-record, tab-progress, tab-population, tab-templates, tab-dates, cycle-status
 * (data-status), continue-setup, open-cycle, start-calibration, open-calibration, release-cycle,
 * close-cycle, progress-tab, members-tab, drift, joiner, leaver, add-person, exclude-person,
 * include-person, set-manager, amend-review, members-row (data-id), templates-tab, template-card,
 * dates-tab, save-dates, release-dialog, release-name, release-confirm
 */

type Confirm = 'open' | 'calibration' | 'close';

/**
 * One review cycle: its status and dates, the progress of everyone in it, who is in it (and the
 * changes HR makes to that), the templates, and the dates. The action offered depends on where the
 * cycle stands.
 */
export function CycleRecord({ cycleId }: { cycleId: string }) {
  const t = useTranslations('performanceCycles.record');
  const stage = useTranslations('performance.common.stage');
  const errorText = useErrorText();
  const day = useDay();
  const utils = trpc.useUtils();
  const access = useCycleAccess();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [releasing, setReleasing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const cycle = trpc.performance.cycles.get.useQuery(
    { id: cycleId },
    { retry: false, refetchOnWindowFocus: false },
  );
  const options = trpc.performance.cycles.options.useQuery(undefined, {
    enabled: access.manage,
    retry: false,
    staleTime: 300_000,
    refetchOnWindowFocus: false,
  });
  const open = trpc.performance.cycles.open.useMutation();
  const startCalibration = trpc.performance.cycles.startCalibration.useMutation();
  const close = trpc.performance.cycles.close.useMutation();

  const refresh = () => {
    void utils.performance.cycles.invalidate();
    void utils.performance.reviews.team.invalidate();
    void utils.performance.calibration.view.invalidate();
  };
  const run = (kind: Confirm) => {
    setFailure(null);
    const callbacks = {
      onSuccess: () => {
        toast({
          title:
            kind === 'open'
              ? t('opened')
              : kind === 'calibration'
                ? t('calibrationStarted')
                : t('closed'),
          tone: 'positive' as const,
        });
        refresh();
      },
      onError: (error: unknown) => setFailure(errorText(error)),
    };
    if (kind === 'open') open.mutate({ id: cycleId }, callbacks);
    else if (kind === 'calibration') startCalibration.mutate({ id: cycleId }, callbacks);
    else close.mutate({ id: cycleId }, callbacks);
  };

  if (cycle.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!cycle.data) {
    return (
      <div className="p-6">
        <LoadError query={cycle} title={errorText(cycle.error)} />
      </div>
    );
  }
  const c = cycle.data;
  const running = c.status === 'open' || c.status === 'calibration';

  const actions = (
    <>
      {c.status === 'draft' && access.manage && (
        <>
          <Button
            leading={<Send />}
            onClick={() => setConfirm('open')}
            loading={open.isPending}
            data-testid="open-cycle"
          >
            {t('open')}
          </Button>
          <Button asChild variant="primary">
            <Link href={`/staff/performance/cycles/new?cycle=${c.id}`} data-testid="continue-setup">
              <Pencil aria-hidden="true" />
              {t('continueSetup')}
            </Link>
          </Button>
        </>
      )}
      {c.status === 'open' && access.manage && (
        <Button
          variant="primary"
          leading={<Gavel />}
          onClick={() => setConfirm('calibration')}
          loading={startCalibration.isPending}
          data-testid="start-calibration"
        >
          {t('toCalibration')}
        </Button>
      )}
      {c.status === 'calibration' && (
        <>
          {access.calibrationRead && (
            <Button asChild>
              <Link
                href={`/staff/performance/calibration?cycle=${c.id}`}
                data-testid="open-calibration"
              >
                {t('openCalibration')}
              </Link>
            </Button>
          )}
          {access.release && (
            <Button
              variant="primary"
              leading={<Send />}
              onClick={() => setReleasing(true)}
              data-testid="release-cycle"
            >
              {t('release')}
            </Button>
          )}
        </>
      )}
      {c.status === 'released' && access.manage && (
        <Button
          variant="primary"
          leading={<XCircle />}
          onClick={() => setConfirm('close')}
          loading={close.isPending}
          data-testid="close-cycle"
        >
          {t('closeCycle')}
        </Button>
      )}
    </>
  );

  return (
    <div data-testid="cycle-record" data-status={c.status}>
      <RecordPage
        notice={cycle.isError && <LoadError query={cycle} title={errorText(cycle.error)} />}
        header={{
          title: c.name,
          subtitle: t('subtitle', { start: day(c.periodStart), end: day(c.periodEnd) }),
          back: { href: '/staff/performance/cycles', label: t('back') },
          meta: (
            <>
              <CycleStatusBadge status={c.status} />
              {running && (
                <span className="text-callout text-text-2" data-testid="cycle-stage">
                  {t('stageNow', { stage: stage(c.stage) })}
                </span>
              )}
            </>
          ),
          actions,
        }}
        tabs={[
          { value: 'progress', label: <span data-testid="tab-progress">{t('tabProgress')}</span> },
          {
            value: 'population',
            label: <span data-testid="tab-population">{t('tabPopulation')}</span>,
          },
          {
            value: 'templates',
            label: <span data-testid="tab-templates">{t('tabTemplates')}</span>,
          },
          { value: 'dates', label: <span data-testid="tab-dates">{t('tabDates')}</span> },
        ]}
        aside={
          <Card padding="md" data-testid="cycle-facts">
            <h2 className="text-headline">{t('factsTitle')}</h2>
            <p className="mt-2 text-callout text-text-2">
              {t('managerRule', { date: day(c.cutoffDate) })}
            </p>
            <p className="mt-2 text-callout text-text-2">{t('frozenRule')}</p>
          </Card>
        }
      >
        {failure && (
          <div className="pt-4">
            <Banner tone="negative" title={failure} />
          </div>
        )}
        {c.status === 'calibration' && !access.release && (
          <div className="pt-4">
            <Banner tone="info" title={t('noReleaseRight')} />
          </div>
        )}
        <TabPanel value="progress">
          <ProgressTab cycle={c} />
        </TabPanel>
        <TabPanel value="population">
          <MembersTab cycle={c} access={access} />
        </TabPanel>
        <TabPanel value="templates">
          {options.isError && <LoadError query={options} title={errorText(options.error)} />}
          <div className="flex flex-col gap-4" data-testid="templates-tab">
            {c.status !== 'draft' && <Banner tone="info" title={t('templatesFrozen')} />}
            {c.templates.length === 0 ? (
              <EmptyState compact illustration="documents" title={t('templatesEmpty')} />
            ) : (
              <ul className="flex flex-col gap-3" aria-label={t('tabTemplates')}>
                {c.templates.map((template) => (
                  <li key={template.id}>
                    <TemplateCard template={template} options={options.data} />
                  </li>
                ))}
              </ul>
            )}
            {c.status === 'draft' && access.manage && (
              <div>
                <Button asChild>
                  <Link href={`/staff/performance/cycles/new?cycle=${c.id}`}>
                    {t('editTemplates')}
                  </Link>
                </Button>
              </div>
            )}
          </div>
        </TabPanel>
        <TabPanel value="dates">
          <DatesTab key={datesKey(c)} cycle={c} access={access} />
        </TabPanel>
      </RecordPage>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(next) => {
          if (!next) setConfirm(null);
        }}
        title={
          confirm === 'open'
            ? t('openTitle')
            : confirm === 'calibration'
              ? t('calibrationTitle')
              : t('closeTitle')
        }
        description={
          confirm === 'open'
            ? t('openText', { date: day(c.cutoffDate) })
            : confirm === 'calibration'
              ? t('calibrationText')
              : t('closeText')
        }
        confirmLabel={
          confirm === 'open'
            ? t('open')
            : confirm === 'calibration'
              ? t('toCalibration')
              : t('closeCycle')
        }
        onConfirm={() => {
          if (confirm) run(confirm);
        }}
      />
      <ReleaseDialog open={releasing} onOpenChange={setReleasing} cycle={c} onDone={refresh} />
    </div>
  );
}
