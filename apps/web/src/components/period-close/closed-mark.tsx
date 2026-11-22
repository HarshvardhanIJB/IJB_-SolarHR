'use client';

import { Badge } from '@solarhr/ui';
import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { trpc } from '../../trpc/client';

/**
 * Which days of the given people lie in a closed period (the attendance and leave screens mark them).
 * Answers only for people the caller may already see; quiet (no marks) when the call is refused.
 */
export function useClosedDays(
  personIds: readonly string[],
  from: string | null,
  to: string | null,
) {
  const query = trpc.periodClose.closed.days.useQuery(
    { personIds: [...personIds], from: from ?? '2000-01-01', to: to ?? '2000-01-01' },
    {
      enabled: personIds.length > 0 && from !== null && to !== null,
      retry: false,
      staleTime: 15_000,
    },
  );
  const ranges = query.data;
  return useCallback(
    (personId: string, date: string): boolean =>
      (ranges ?? []).some((r) => r.personId === personId && r.from <= date && r.to >= date),
    [ranges],
  );
}

/** "Closed": this day is frozen because its period is closed. */
export function ClosedBadge({ className }: { className?: string | undefined }) {
  const t = useTranslations('periodClose.closedMark');
  return (
    <Badge tone="neutral" icon={<Lock />} className={className}>
      {t('label')}
    </Badge>
  );
}
