'use client';

import { Combobox, Field } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { Audience, AudienceOptions } from './hooks';

const PARTS = [
  ['departmentIds', 'departments'],
  ['locationIds', 'locations'],
  ['gradeIds', 'grades'],
  ['legalEntityIds', 'legalEntities'],
] as const;

/** Departments, locations, grades and companies; every list that names something must match. */
export function AudiencePicker({
  value,
  options,
  onChange,
}: {
  value: Audience;
  options: AudienceOptions | undefined;
  onChange: (next: Audience) => void;
}) {
  const t = useTranslations('engagement.audience');
  return (
    <fieldset className="flex flex-col gap-4" data-testid="audience">
      <legend className="text-headline">{t('title')}</legend>
      <p className="text-callout text-text-2">{t('hint')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {PARTS.map(([key, name]) => (
          <Field key={key} label={t(name)}>
            <Combobox
              multiple
              value={value[key]}
              onValueChange={(ids) => onChange({ ...value, [key]: ids })}
              placeholder={t('all')}
              searchPlaceholder={t('search')}
              emptyText={t('none')}
              options={(options?.[name] ?? []).map((o) => ({ value: o.id, label: o.name }))}
            />
          </Field>
        ))}
      </div>
    </fieldset>
  );
}
