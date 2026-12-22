'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { INSTALMENT_TONE, STATUS_TONE } from './hooks';

/** The state of a loan in words and tone. */
export function LoanStatusBadge({ status }: { status: string }) {
  const t = useTranslations('loans.status');
  return (
    <Badge tone={STATUS_TONE[status] ?? 'neutral'} icon={false}>
      <span data-testid="loan-status" data-status={status}>
        {t(status as never)}
      </span>
    </Badge>
  );
}

/** The state of one instalment: scheduled, recovered, short (part carried forward) or cancelled. */
export function InstalmentBadge({ status }: { status: string }) {
  const t = useTranslations('loans.instalment');
  return (
    <Badge tone={INSTALMENT_TONE[status] ?? 'neutral'} icon={false}>
      <span data-testid="instalment-status" data-status={status}>
        {t(status as never)}
      </span>
    </Badge>
  );
}
