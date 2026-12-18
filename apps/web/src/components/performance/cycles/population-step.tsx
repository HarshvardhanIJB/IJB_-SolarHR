'use client';

import { Badge, Banner, Combobox, Field, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useDay } from '../hooks';
import type { CycleForm, CycleOptions, PopulationPreview } from './model';

const SHOWN = 10;

/**
 * Step 2: who is in the cycle. Departments, grades and legal entities narrow the population (an
 * empty list does not narrow); the preview reads the seats on the cut-off date, as opening will.
 */
export function PopulationStep({
  form,
  onChange,
  options,
  preview,
  cutoffReady,
  fetching,
}: {
  form: CycleForm;
  onChange: (next: CycleForm) => void;
  options: CycleOptions | undefined;
  preview: PopulationPreview | undefined;
  cutoffReady: boolean;
  fetching: boolean;
}) {
  const t = useTranslations('performanceCycles.population');
  const day = useDay();
  const filter = form.filter;
  const shared = {
    searchPlaceholder: t('searchPlaceholder'),
    emptyText: t('none'),
  };
  return (
    <div className="flex flex-col gap-6" data-testid="wizard-population">
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="mt-1 text-body text-text-2">{t('intro', { date: day(form.cutoffDate) })}</p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <div data-testid="filter-departments">
          <Field label={t('departments')}>
            <Combobox
              multiple
              {...shared}
              placeholder={t('departmentsPlaceholder')}
              options={(options?.departments ?? []).map((d) => ({ value: d.id, label: d.name }))}
              value={filter.departmentIds}
              onValueChange={(departmentIds) =>
                onChange({ ...form, filter: { ...filter, departmentIds } })
              }
            />
          </Field>
        </div>
        <div data-testid="filter-grades">
          <Field label={t('grades')}>
            <Combobox
              multiple
              {...shared}
              placeholder={t('gradesPlaceholder')}
              options={(options?.grades ?? []).map((g) => ({
                value: g.id,
                label: g.label,
                hint: g.code,
              }))}
              value={filter.gradeIds}
              onValueChange={(gradeIds) => onChange({ ...form, filter: { ...filter, gradeIds } })}
            />
          </Field>
        </div>
        <div data-testid="filter-entities">
          <Field label={t('entities')}>
            <Combobox
              multiple
              {...shared}
              placeholder={t('entitiesPlaceholder')}
              options={(options?.legalEntities ?? []).map((e) => ({ value: e.id, label: e.name }))}
              value={filter.legalEntityIds}
              onValueChange={(legalEntityIds) =>
                onChange({ ...form, filter: { ...filter, legalEntityIds } })
              }
            />
          </Field>
        </div>
      </div>

      <section
        className="flex flex-col gap-4 rounded-card border border-border bg-surface-2 p-4"
        aria-labelledby="population-preview"
        aria-busy={fetching}
        data-testid="population-preview"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="population-preview" className="text-headline">
            {t('previewTitle')}
          </h3>
          {fetching && <span className="text-callout text-text-2">{t('refreshing')}</span>}
        </div>
        {!cutoffReady ? (
          <p className="text-callout text-text-2">{t('cutoffMissing')}</p>
        ) : !preview ? (
          <Skeleton className="h-24" rounded="card" />
        ) : (
          <>
            <p className="text-title-2" data-testid="preview-count" data-count={preview.count}>
              {t('count', { count: preview.count })}
            </p>
            <div className="flex flex-wrap gap-2">
              <Badge tone={preview.withoutManager > 0 ? 'warning' : 'neutral'} icon={false}>
                <span data-testid="preview-without-manager">
                  {t('withoutManager')}: {preview.withoutManager}
                </span>
              </Badge>
              <Badge tone={preview.withoutTemplate > 0 ? 'warning' : 'neutral'} icon={false}>
                <span data-testid="preview-without-template">
                  {t('withoutTemplate')}: {preview.withoutTemplate}
                </span>
              </Badge>
            </div>
            {preview.count === 0 && <Banner tone="warning" title={t('emptyWarning')} />}
            {preview.withoutManager > 0 && (
              <p className="text-callout text-text-2">{t('managerNote')}</p>
            )}
            {preview.rows.length > 0 && (
              <>
                <ul className="flex flex-col divide-y divide-border" aria-label={t('previewTitle')}>
                  {preview.rows.slice(0, SHOWN).map((row) => (
                    <li
                      key={row.personId}
                      className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between"
                      data-testid="preview-row"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-body">{row.name}</span>
                        <span className="block truncate text-callout text-text-2">
                          {[row.departmentName, row.gradeLabel].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5 text-callout text-text-2">
                        {row.hasManager ? (
                          <span>{row.managerName}</span>
                        ) : (
                          <Badge tone="warning" icon={false}>
                            {t('noManager')}
                          </Badge>
                        )}
                        {row.templateName ? (
                          <span>· {row.templateName}</span>
                        ) : (
                          <Badge tone="warning" icon={false}>
                            {t('noTemplate')}
                          </Badge>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
                {preview.count > SHOWN && (
                  <p className="text-caption text-text-2">
                    {t('showing', {
                      shown: Math.min(SHOWN, preview.rows.length),
                      count: preview.count,
                    })}
                  </p>
                )}
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}
