'use client';

import { Button, Card } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { CLAIM_NEXT, type ClaimStatus } from '@solarhr/module-benefits/client';
import { dayText, useMoney } from './hooks';
import type { ClaimRow } from './hooks';
import { ClaimBadge } from './status';

/** One claim as a card: who, where, when, how much, and each step with its date. */
export function ClaimCard({
  claim,
  showPerson,
  onStep,
}: {
  claim: ClaimRow;
  showPerson: boolean;
  /** Offered when the claim can still move and the viewer may move it. */
  onStep?: ((claim: ClaimRow) => void) | undefined;
}) {
  const t = useTranslations('benefits.claim');
  const status = useTranslations('benefits.status.claim');
  const money = useMoney();
  const amounts = [
    { key: 'claimed', value: claim.claimedPaise },
    { key: 'approved', value: claim.approvedPaise },
    { key: 'settled', value: claim.settledPaise },
  ] as const;
  return (
    <Card as="article" className="flex flex-col gap-2" data-testid="claim" data-id={claim.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-callout">{claim.hospital}</p>
          <p className="text-caption text-text-2">
            {showPerson ? `${claim.personName} · ` : ''}
            {claim.patientName} · {t(`modes.${claim.mode}` as never)} · {claim.policyName}
          </p>
        </div>
        <ClaimBadge status={claim.status} />
      </div>
      <p className="text-caption text-text-2">
        {claim.dischargedOn
          ? t('stay', { from: dayText(claim.admittedOn), to: dayText(claim.dischargedOn) })
          : t('since', { from: dayText(claim.admittedOn) })}
      </p>
      <p className="num text-callout">
        {amounts
          .filter((a) => a.value !== null)
          .map((a) => `${t(`amount.${a.key}`)} ${money(a.value)}`)
          .join(' · ')}
      </p>
      <ol className="flex flex-col gap-0.5 text-caption text-text-2">
        {claim.steps.map((step, i) => (
          <li key={`${step.status}-${i}`} data-testid="claim-step">
            {status(step.status as never)} · {dayText(step.onDate)}
          </li>
        ))}
      </ol>
      {onStep && CLAIM_NEXT[claim.status as ClaimStatus].length > 0 && (
        <div>
          <Button size="sm" onClick={() => onStep(claim)} data-testid="claim-add-step">
            {t('addStep')}
          </Button>
        </div>
      )}
    </Card>
  );
}
