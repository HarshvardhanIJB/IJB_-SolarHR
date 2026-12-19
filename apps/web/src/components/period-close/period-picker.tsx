'use client';

import { Badge, Select } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { PERIOD_TONE, usePeriodLabel, type PeriodItem } from './hooks';

/** Choose which attendance period a screen shows. */
export function PeriodPicker({
  periods,
  value,
  onChange,
  entityNames,
}: {
  periods: readonly PeriodItem[];
  value: string | null;
  onChange: (id: string) => void;
  /** Names of legal entities, shown only when there is more than one. */
  entityNames?: ReadonlyMap<string, string>;
}) {
  const t = useTranslations('periodClose.period');
  const label = usePeriodLabel();
  const multiple = new Set(periods.map((p) => p.legalEntityId)).size > 1;
  return (
    <Select
      className="w-full sm:w-72"
      aria-label={t('choose')}
      {...(value ? { value } : {})}
      onValueChange={onChange}
      options={periods.map((p) => ({
        value: p.id,
        label: `${label(p.from, p.to)}${multiple ? ` · ${entityNames?.get(p.legalEntityId) ?? p.legalEntityName ?? ''}` : ''}`,
        meta: <span className="text-text-2">{t(`status.${p.status}`)}</span>,
      }))}
    />
  );
}

export function PeriodStatusBadge({ status }: { status: PeriodItem['status'] }) {
  const t = useTranslations('periodClose.period');
  return <Badge tone={PERIOD_TONE[status]}>{t(`status.${status}`)}</Badge>;
}
