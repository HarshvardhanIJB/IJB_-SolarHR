'use client';

import { Banner, DescriptionList } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useDay } from '../hooks';
import type { CycleForm, CycleOptions, PopulationPreview, TemplateView } from './model';

/**
 * Step 4: everything the cycle will do, in one place, and what stops it from opening. Opening
 * itself is the button in the footer, behind a confirmation.
 */
export function ReviewStep({
  form,
  preview,
  templates,
  options,
}: {
  form: CycleForm;
  preview: PopulationPreview | undefined;
  templates: TemplateView[];
  options: CycleOptions | undefined;
}) {
  const t = useTranslations('performanceCycles.review');
  const basics = useTranslations('performanceCycles.basics');
  const wizard = useTranslations('performanceCycles.wizard');
  const day = useDay();
  const filter = form.filter;
  const narrowing = [
    ...filter.departmentIds.map((id) => options?.departments.find((d) => d.id === id)?.name),
    ...filter.gradeIds.map((id) => options?.grades.find((g) => g.id === id)?.label),
    ...filter.legalEntityIds.map((id) => options?.legalEntities.find((e) => e.id === id)?.name),
  ].filter((name): name is string => Boolean(name));
  const days = Number(form.reminderDays);

  return (
    <div className="flex flex-col gap-6" data-testid="wizard-review">
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="mt-1 text-body text-text-2">{t('intro')}</p>
      </div>

      {preview && preview.count === 0 && <Banner tone="warning" title={t('blockedEmpty')} />}
      {preview && preview.withoutTemplate > 0 && (
        <Banner tone="warning" title={t('blockedNoTemplate')} />
      )}
      {preview && preview.withoutManager > 0 && (
        <Banner tone="info" title={t('noManager', { count: preview.withoutManager })}>
          {t('noManagerText')}
        </Banner>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="review-dates">
        <h3 id="review-dates" className="text-headline">
          {t('datesSection')}
        </h3>
        <DescriptionList
          columns={2}
          items={[
            { label: basics('periodStart'), value: day(form.periodStart) },
            { label: basics('periodEnd'), value: day(form.periodEnd) },
            { label: basics('cutoff'), value: day(form.cutoffDate) },
            { label: basics('goalLock'), value: day(form.goalLockDate) },
            { label: basics('selfDue'), value: day(form.selfDueOn) },
            { label: basics('peerDue'), value: day(form.peerDueOn) },
            { label: basics('managerDue'), value: day(form.managerDueOn) },
            { label: basics('calibrationDue'), value: day(form.calibrationDueOn) },
            { label: basics('plannedRelease'), value: day(form.plannedReleaseOn) },
            { label: basics('reminders'), value: t('reminderLine', { days }) },
          ]}
        />
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="review-people">
        <h3 id="review-people" className="text-headline">
          {t('peopleSection')}
        </h3>
        <p className="text-body" data-testid="review-count">
          {preview ? t('peopleLine', { count: preview.count }) : wizard('notSet')}
        </p>
        <p className="text-callout text-text-2">
          {narrowing.length > 0 ? t('narrowedTo', { names: narrowing.join(', ') }) : t('everyone')}
        </p>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="review-templates">
        <h3 id="review-templates" className="text-headline">
          {t('templatesSection')}
        </h3>
        <ul className="flex flex-col gap-1 text-body" data-testid="review-templates">
          {templates.map((template) => (
            <li key={template.id}>{template.name}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
