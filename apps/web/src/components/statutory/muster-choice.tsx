'use client';

import { Field, Select } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useDayLabel } from './hooks';

/** The company and the attendance cycle a muster is for, with the fields that choose them. */
export function useMusterChoice() {
  const t = useTranslations('statutory.muster');
  const day = useDayLabel();
  const entities = trpc.muster.entities.useQuery(undefined, { retry: false });
  const [entity, setEntity] = useState('');
  const [period, setPeriod] = useState('');
  const entityId = entity || entities.data?.[0]?.id || '';
  const periods = trpc.muster.periods.useQuery(
    { legalEntityId: entityId },
    { enabled: entityId !== '', retry: false },
  );
  const periodId = periods.data?.some((p) => p.id === period)
    ? period
    : (periods.data?.[0]?.id ?? '');
  const fields = (
    <>
      {(entities.data?.length ?? 0) > 1 && (
        <Field label={t('entity')}>
          <Select
            aria-label={t('entity')}
            value={entityId}
            onValueChange={setEntity}
            options={(entities.data ?? []).map((e) => ({ value: e.id, label: e.name }))}
          />
        </Field>
      )}
      {(periods.data?.length ?? 0) > 0 && (
        <Field label={t('cycle')}>
          <Select
            aria-label={t('cycle')}
            value={periodId}
            onValueChange={setPeriod}
            options={(periods.data ?? []).map((p) => ({
              value: p.id,
              label: t(p.status === 'closed' ? 'cycleClosed' : 'cycleOpen', {
                from: day(p.from),
                to: day(p.to),
              }),
            }))}
          />
        </Field>
      )}
    </>
  );
  return { entities, periods, entityId, periodId, fields };
}
