'use client';

import { Banner, Button, Card, DescriptionList, Field, Input, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useDay, useErrorText, type CycleView } from '../hooks';
import {
  earliestFor,
  cycleProblem,
  formOf,
  inputOf,
  useOrgToday,
  type DateKey,
  type useCycleAccess,
} from './model';
import { DateField } from './parts';

const MOVABLE: {
  key: DateKey;
  label: 'goalLock' | 'selfDue' | 'peerDue' | 'managerDue' | 'calibrationDue' | 'plannedRelease';
}[] = [
  { key: 'goalLockDate', label: 'goalLock' },
  { key: 'selfDueOn', label: 'selfDue' },
  { key: 'peerDueOn', label: 'peerDue' },
  { key: 'managerDueOn', label: 'managerDue' },
  { key: 'calibrationDueOn', label: 'calibrationDue' },
  { key: 'plannedReleaseOn', label: 'plannedRelease' },
];

/** What identifies the dates of a cycle, so the tab starts again from the saved ones after a save. */
export const datesKey = (cycle: CycleView): string =>
  [
    cycle.status,
    cycle.goalLockDate,
    cycle.selfDueOn,
    cycle.peerDueOn,
    cycle.managerDueOn,
    cycle.calibrationDueOn,
    cycle.plannedReleaseOn,
    cycle.reminderDays,
  ].join('|');

/**
 * The Dates tab. While the cycle is open or in calibration the stage dates and the reminders can
 * move; the period, the cut-off date and the population are fixed from the day it was opened.
 */
export function DatesTab({
  cycle,
  access,
}: {
  cycle: CycleView;
  access: ReturnType<typeof useCycleAccess>;
}) {
  const t = useTranslations('performanceCycles.dates');
  const basics = useTranslations('performanceCycles.basics');
  const errors = useTranslations('performance.errors');
  const day = useDay();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const [form, setForm] = useState(() => formOf(cycle));
  const [failure, setFailure] = useState<string | null>(null);
  const earliest = (key: string) => {
    const min = earliestFor(key, form);
    return min ? { min } : {};
  };
  const update = trpc.performance.cycles.update.useMutation();

  const editable = access.manage && (cycle.status === 'open' || cycle.status === 'calibration');
  const problem = cycleProblem(form);
  const saved = formOf(cycle);
  const changed =
    MOVABLE.some((item) => form[item.key] !== saved[item.key]) ||
    form.reminderDays !== saved.reminderDays;

  const save = () => {
    setFailure(null);
    update.mutate(
      { id: cycle.id, cycle: inputOf(form) },
      {
        onSuccess: () => {
          toast({ title: t('saved'), tone: 'positive' });
          void utils.performance.cycles.invalidate();
        },
        onError: (error) => setFailure(errorText(error)),
      },
    );
  };

  const fixed = [
    { label: basics('periodStart'), value: day(cycle.periodStart) },
    { label: basics('periodEnd'), value: day(cycle.periodEnd) },
    { label: basics('cutoff'), value: day(cycle.cutoffDate) },
  ];

  return (
    <div className="flex flex-col gap-6" data-testid="dates-tab">
      {cycle.status === 'draft' && (
        <Banner
          tone="info"
          title={t('draftText')}
          action={
            access.manage ? (
              <Button asChild size="sm">
                <Link href={`/staff/performance/cycles/new?cycle=${cycle.id}`}>
                  {t('setupLink')}
                </Link>
              </Button>
            ) : undefined
          }
        />
      )}
      {(cycle.status === 'released' || cycle.status === 'closed') && (
        <Banner tone="info" title={t('closedText')} />
      )}
      {editable && (
        <Banner tone="info" title={t('lockedTitle')}>
          {t('lockedText')}
        </Banner>
      )}

      <Card padding="md">
        <h2 className="text-headline">{t('fixedSection')}</h2>
        <div className="mt-3">
          <DescriptionList columns={2} items={fixed} />
        </div>
      </Card>

      <Card padding="md">
        <h2 className="text-headline">{t('stageSection')}</h2>
        {editable ? (
          <div className="mt-4 flex flex-col gap-5">
            {failure && <Banner tone="negative" title={failure} />}
            {problem && <Banner tone="warning" title={errors(problem)} />}
            <div className="grid gap-4 sm:grid-cols-2">
              {MOVABLE.map((item) => (
                <DateField
                  key={item.key}
                  label={basics(item.label)}
                  value={form[item.key]}
                  onChange={(value) => setForm({ ...form, [item.key]: value })}
                  today={today}
                  {...earliest(item.key)}
                  testId={`dates-${item.key}`}
                />
              ))}
            </div>
            <Field label={basics('reminders')} hint={basics('remindersHint')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={30}
                value={form.reminderDays}
                onChange={(e) => setForm({ ...form, reminderDays: e.target.value })}
                boxClassName="sm:w-32"
                data-testid="dates-reminder-days"
              />
            </Field>
            <div>
              <Button
                variant="primary"
                loading={update.isPending}
                disabled={!changed || problem !== null}
                onClick={save}
                data-testid="save-dates"
              >
                {t('save')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-3">
            <DescriptionList
              columns={2}
              items={[
                ...MOVABLE.map((item) => ({
                  label: basics(item.label),
                  value: day(cycle[item.key]),
                })),
                { label: basics('reminders'), value: String(cycle.reminderDays) },
              ]}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
