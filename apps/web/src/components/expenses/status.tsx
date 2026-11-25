'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { STATUS_TONE } from './hooks';

/** The status of a claim in words and tone; an emergency claim with bills still to come says so. */
export function ClaimStatusBadge({
  status,
  billsPending,
  kind,
  payHold,
}: {
  status: string;
  billsPending?: boolean | undefined;
  kind?: string | undefined;
  payHold?: boolean | undefined;
}) {
  const t = useTranslations('expenses.status');
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={STATUS_TONE[status] ?? 'neutral'} icon={false}>
        <span data-testid="claim-status" data-status={status}>
          {t(
            (kind === 'emergency' && status === 'submitted'
              ? 'submittedEmergency'
              : status) as never,
          )}
        </span>
      </Badge>
      {payHold && (
        <Badge tone="warning" icon={false}>
          {t('payHold')}
        </Badge>
      )}
      {billsPending && (
        <Badge tone="warning" icon={false}>
          {t('billsPending')}
        </Badge>
      )}
    </span>
  );
}
