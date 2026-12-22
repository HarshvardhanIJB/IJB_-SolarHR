'use client';

import { DatePicker, Field, Select } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { STATE_CODES, type ReadScope } from './hooks';

const ALL = '*';

/** "As of" date and state: which version applies on that day for that place. */
export function ScopeBar({
  scope,
  onChange,
}: {
  scope: ReadScope;
  onChange: (scope: ReadScope) => void;
}) {
  const t = useTranslations('rules.scope');
  const ts = useTranslations('rules.states');
  return (
    <div className="flex flex-wrap items-end gap-3" role="group" aria-label={t('label')}>
      <Field label={t('asOf')} className="w-44">
        <DatePicker
          clearable={false}
          value={scope.asOf}
          onValueChange={(d) => d && onChange({ ...scope, asOf: d })}
          placeholder={t('asOf')}
        />
      </Field>
      <Field label={t('state')} className="w-56">
        <Select
          value={scope.state || ALL}
          onValueChange={(v) => onChange({ ...scope, state: v === ALL ? '' : v })}
          options={[
            { value: ALL, label: t('allIndia') },
            ...STATE_CODES.map((code) => ({ value: code, label: `${ts(code)} (${code})` })),
          ]}
        />
      </Field>
    </div>
  );
}
