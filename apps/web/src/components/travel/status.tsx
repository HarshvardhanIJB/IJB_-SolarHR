'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { STATUS_TONE } from './hooks';

/** The status of a trip in words and tone; a cancelled trip still owing a settlement says so. */
export function TripStatusBadge({
  status,
  settlementOpen,
}: {
  status: string;
  settlementOpen?: boolean | undefined;
}) {
  const t = useTranslations('travel.status');
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={STATUS_TONE[status] ?? 'neutral'} icon={false}>
        <span data-testid="trip-status" data-status={status}>
          {t(status as never)}
        </span>
      </Badge>
      {status === 'cancelled' && settlementOpen && (
        <Badge tone="warning" icon={false}>
          {t('settlementOpen')}
        </Badge>
      )}
    </span>
  );
}
