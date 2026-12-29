'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { createContext, useContext } from 'react';
import { STATUS_TONE } from './hooks';

/** Set around a person's own claims: waiting on somebody else is then quiet, not an attention state. */
export const OwnClaims = createContext(false);
const WAITING = ['submitted', 'verified'];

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
  const own = useContext(OwnClaims);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge
        tone={own && WAITING.includes(status) ? 'neutral' : (STATUS_TONE[status] ?? 'neutral')}
        icon={false}
      >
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
