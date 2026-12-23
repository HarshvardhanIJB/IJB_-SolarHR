'use client';

import { Badge, Card, CardHeader } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { ApprovalPanel } from '../org/approval-panel';
import type { RouterOutputs } from '../org/hooks';
import { stateLabel } from './shared';

type Change = RouterOutputs['company']['entities']['changes'][number];

/**
 * Proposals waiting for a decision: what each is about, and the approval below it, where the person
 * whose turn it is decides (never the one who proposed it). Everyone with the set-up permission sees them.
 */
export function PendingChanges({
  changes,
  onDecided,
}: {
  changes: Change[];
  onDecided: () => void;
}) {
  const t = useTranslations('company.pending');
  const waiting = changes.filter((c) => c.status === 'pending' || c.status === 'sent_back');
  if (waiting.length === 0) return null;
  return (
    <section aria-label={t('title')} className="mb-6 flex flex-col gap-4">
      <h2 className="text-title-2">{t('title')}</h2>
      {waiting.map((change) => {
        const details = Object.entries(change.details).filter(([key]) => key !== 'slot');
        return (
          <Card key={change.id}>
            <CardHeader
              title={change.label}
              subtitle={t(`kind.${change.kind}`)}
              action={<Badge tone="warning">{t('waiting')}</Badge>}
            />
            {details.length > 0 && (
              <dl className="mb-4 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                {details.map(([key, value]) => (
                  <div key={key} className="flex gap-2">
                    <dt className="text-callout text-text-2">{t(`field.${key}` as never)}</dt>
                    <dd className="text-body">{key === 'stateCode' ? stateLabel(value) : value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {change.approvalRequestId && (
              <ApprovalPanel requestId={change.approvalRequestId} onDecided={onDecided} />
            )}
          </Card>
        );
      })}
    </section>
  );
}
