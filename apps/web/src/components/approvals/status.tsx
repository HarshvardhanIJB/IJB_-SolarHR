'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

const TONES = {
  pending: 'warning',
  approved: 'positive',
  rejected: 'negative',
  sent_back: 'warning',
  withdrawn: 'neutral',
  closed_by_hr: 'neutral',
} as const;

/** Where a request stands, in words: a pending one says which step it waits on. */
export function RequestStatus({
  status,
  stepName,
  className,
}: {
  status: string;
  stepName?: string | null;
  className?: string;
}) {
  const t = useTranslations('home.inbox.status');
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
