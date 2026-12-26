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

export function ConfidenceBadge({
  confidence,
  sources,
}: Pick<FieldState, 'confidence'> & { sources: readonly { kind: string }[] }) {
  const t = useTranslations('rules.confidence');
  // Confirmed on a department's page or release only is not confirmed on the law's own text.
  if (
    confidence === 'primary_confirmed' &&
    sources.length > 0 &&
    sources.every((s) => s.kind === 'official_summary')
  )
    return (
      <Badge tone="accent" icon={false}>
        {t('official_summary')}
      </Badge>
    );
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
