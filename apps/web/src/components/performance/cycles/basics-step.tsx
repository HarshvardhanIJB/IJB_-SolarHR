'use client';

import { Button, Field, Input } from '@solarhr/ui';
import { CalendarDays } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { earliestFor, suggestedDates, type CycleForm, type DateKey } from './model';
import { DateField } from './parts';

/**
 * Step 1: the name, the review period, the two dates that fix the cycle (cut-off and goal lock),
 * the five stage dates and the reminders. The stage dates may be suggested from the end of the period.
 */
export function BasicsStep({
  form,
  onChange,
  today,
  busy,
}: {
  form: CycleForm;
  onChange: (next: CycleForm) => void;
  today: string | null;
  /** Nothing can be edited while the step is being saved. */
  busy: boolean;
}) {
  const t = useTranslations('performanceCycles.basics');
  const set = (key: DateKey) => (value: string) => onChange({ ...form, [key]: value });
  const field = (key: DateKey, label: string, hint?: string) => {
    const min = earliestFor(key, form);
    return (
      <DateField
        key={key}
        label={label}
        {...(hint ? { hint } : {})}
        value={form[key]}
        onChange={set(key)}
        today={today}
        {...(min ? { min } : {})}
        disabled={busy}
        testId={`cycle-${key}`}
      />
    );
  };
  return (
    <div className="flex flex-col gap-8" data-testid="wizard-basics">
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="mt-1 text-body text-text-2">{t('intro')}</p>
      </div>

      <Field label={t('name')} hint={t('nameHint')} required>
        <Input
          value={form.name}
          maxLength={120}
          disabled={busy}
          onChange={(e) => onChange({ ...form, name: e.target.value })}
          data-testid="cycle-name"
        />
      </Field>

      <section className="flex flex-col gap-3" aria-labelledby="basics-period">
        <h3 id="basics-period" className="text-headline">
          {t('periodSection')}
        </h3>
        <p className="text-callout text-text-2">{t('periodHint')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('periodStart', t('periodStart'))}
          {field('periodEnd', t('periodEnd'))}
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="basics-fixed">
        <h3 id="basics-fixed" className="text-headline">
          {t('fixedSection')}
        </h3>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('cutoffDate', t('cutoff'), t('cutoffHint'))}
          {field('goalLockDate', t('goalLock'), t('goalLockHint'))}
        </div>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="basics-stages">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id="basics-stages" className="text-headline">
              {t('stagesSection')}
            </h3>
            <p className="text-callout text-text-2">{t('stagesHint')}</p>
          </div>
          <Button
            size="sm"
            leading={<CalendarDays />}
            disabled={busy || !/^\d{4}-\d{2}-\d{2}$/.test(form.periodEnd)}
            onClick={() => onChange({ ...form, ...suggestedDates(form.periodEnd) })}
            data-testid="suggest-dates"
          >
            {t('suggest')}
          </Button>
        </div>
        <p className="text-caption text-text-2">{t('suggestHint')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('selfDueOn', t('selfDue'))}
          {field('peerDueOn', t('peerDue'))}
          {field('managerDueOn', t('managerDue'))}
          {field('calibrationDueOn', t('calibrationDue'))}
          {field('plannedReleaseOn', t('plannedRelease'), t('plannedReleaseHint'))}
        </div>
      </section>

      <Field label={t('reminders')} hint={t('remindersHint')} required>
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          max={30}
          value={form.reminderDays}
          disabled={busy}
          onChange={(e) => onChange({ ...form, reminderDays: e.target.value })}
          boxClassName="sm:w-32"
          data-testid="cycle-reminder-days"
        />
      </Field>
    </div>
  );
}
