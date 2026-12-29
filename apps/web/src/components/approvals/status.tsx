'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

const TONES = {
  // Waiting on someone is the normal course of a request; only one sent back needs its maker.
  pending: 'neutral',
  approved: 'positive',
  rejected: 'negative',
  sent_back: 'warning',
  withdrawn: 'neutral',
  closed_by_hr: 'neutral',
} as const;

/** Where a request stands, in words: a pending one says which step it waits on. */
export function RequestStatus({
  status: engineStatus,
  stepName,
  closedByHr = false,
  className,
}: {
  status: string;
  stepName?: string | null;
  /** Staff closed it by hand: a withdrawn request then reads "Closed by HR", not "Taken back". */
  closedByHr?: boolean;
  className?: string;
}) {
  const t = useTranslations('home.inbox.status');
  const status = engineStatus === 'withdrawn' && closedByHr ? 'closed_by_hr' : engineStatus;
  const tone = TONES[status as keyof typeof TONES] ?? 'neutral';
  const label =
    status === 'pending' && stepName
      ? t('pendingAt', { step: stepName })
      : t((status in TONES ? status : 'pending') as never);
  return (
    <Badge tone={tone} className={className ?? 'max-w-48'}>
      <span className="truncate">{label}</span>
    </Badge>
  );
}
