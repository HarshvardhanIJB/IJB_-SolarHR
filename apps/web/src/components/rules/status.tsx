'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { FieldState, VersionSummary } from './hooks';

/** Status of a version: draft (and where it is in approval), approved, retired; verified when signed off. */
export function VersionStatusBadge({
  version,
}: {
  version: Pick<VersionSummary, 'status' | 'submission' | 'verified'>;
}) {
  const t = useTranslations('rules.status');
  if (version.status === 'draft') {
    const tone =
      version.submission === 'pending'
        ? 'accent'
        : version.submission === 'none'
          ? 'neutral'
          : 'warning';
    return <Badge tone={tone}>{t(`draft.${version.submission}`)}</Badge>;
  }
  if (version.status === 'retired') return <Badge tone="neutral">{t('retired')}</Badge>;
  return version.verified ? (
    <Badge tone="positive">{t('verified')}</Badge>
  ) : (
    <Badge tone="warning">{t('unverified')}</Badge>
  );
}

export function VerificationBadge({ state }: { state: FieldState['verification'] }) {
  const t = useTranslations('rules.status');
  return state === 'verified' ? (
    <Badge tone="positive">{t('fieldVerified')}</Badge>
  ) : (
    <Badge tone="warning">{t('fieldUnverified')}</Badge>
  );
}

export function ConfidenceBadge({ confidence }: { confidence: FieldState['confidence'] }) {
  const t = useTranslations('rules.confidence');
  const tone =
    confidence === 'primary_confirmed'
      ? 'positive'
      : confidence === 'secondary_only'
        ? 'warning'
        : 'negative';
  return (
    <Badge tone={tone} icon={false}>
      {t(confidence)}
    </Badge>
  );
}
