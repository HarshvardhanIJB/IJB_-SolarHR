'use client';

import { Banner, Button, Card, Combobox, DatePicker, Field, Select, formatDate } from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { FILTER_KEYS, type AnalyticsInput, type FilterKey } from './hooks';

const ALL = 'all';

/** Period, department, location, legal entity, recruiter and requisition. Choices are the viewer's. */
export function AnalyticsFilters({
  filter,
  onChange,
}: {
  filter: AnalyticsInput;
  onChange: (next: Record<string, string | undefined>) => void;
}) {
  const t = useTranslations('analytics.filters');
  const locale = useLocale();
  const options = trpc.hiringAnalytics.options.useQuery(undefined, { retry: false });
  const lists: Record<Exclude<FilterKey, 'requisitionId'>, { id: string; name: string }[]> = {
    departmentId: options.data?.departments ?? [],
    locationId: options.data?.locations ?? [],
    legalEntityId: options.data?.legalEntities ?? [],
    recruiterUserId: options.data?.recruiters ?? [],
  };
  const labels = {
    departmentId: t('department'),
    locationId: t('location'),
    legalEntityId: t('legalEntity'),
    recruiterUserId: t('recruiter'),
  };
  const filtered = FILTER_KEYS.some((key) => filter[key]);
  const day = (key: 'from' | 'to') => (
    <Field label={t(key)}>
      <DatePicker
        clearable={false}
        aria-label={`${t(key)}: ${formatDate(filter[key], locale)}`}
        value={filter[key]}
        onValueChange={(value) => onChange({ [key]: value ?? undefined })}
      />
    </Field>
  );
  return (
    <Card className="mb-6">
      <div
        role="group"
        aria-label={t('label')}
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        {day('from')}
        {day('to')}
        {(Object.keys(lists) as (keyof typeof lists)[])
          // A filter with nothing to choose from is not offered.
          .filter((key) => lists[key].length > 0)
          .map((key) => (
            <Field key={key} label={labels[key]}>
              <Select
                aria-label={labels[key]}
                value={filter[key] ?? ALL}
                onValueChange={(value) => onChange({ [key]: value === ALL ? undefined : value })}
                options={[
                  { value: ALL, label: t('all') },
                  ...lists[key].map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
            </Field>
          ))}
        <Field label={t('requisition')}>
          <Combobox
            aria-label={t('requisition')}
            placeholder={t('all')}
            value={filter.requisitionId ?? null}
            onValueChange={(value) => onChange({ requisitionId: value ?? undefined })}
            options={(options.data?.requisitions ?? []).map((r) => ({
              value: r.id,
              label: r.name,
            }))}
          />
        </Field>
      </div>
      {filtered && (
        <Button
          size="sm"
          className="mt-3"
          onClick={() => onChange(Object.fromEntries(FILTER_KEYS.map((key) => [key, undefined])))}
        >
          {t('clear')}
        </Button>
      )}
      {filter.from > filter.to && (
        <div className="mt-3">
          <Banner tone="negative" title={t('badPeriod')} />
        </div>
      )}
    </Card>
  );
}
