'use client';

import {
  Badge,
  Card,
  CardHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { ApprovalPanel } from '../org/approval-panel';
import { WaitingPictures } from '../pay-documents/branding-card';
import type { RouterOutputs } from '../org/hooks';
import { useStateLabel } from './shared';

export type Change = RouterOutputs['company']['entities']['changes'][number];

/** The words for a field of a preview: a fixed one, or a registration of some kind and state. */
function useFieldLabel() {
  const t = useTranslations('company.pending');
  const tk = useTranslations('company.entities.kinds');
  const stateLabel = useStateLabel();
  return (field: string): string => {
    if (field.startsWith('registration.')) {
      const [, kind, rest, authority] = field.split('.');
      const base = tk((kind ?? 'other') as never);
      const named = rest && rest !== 'authority' ? `${base} (${stateLabel(rest)})` : base;
      return rest === 'authority' || authority === 'authority'
        ? t('field.registrationAuthority', { name: named })
        : t('field.registration', { name: named });
    }
    return t.has(`field.${field}` as never) ? t(`field.${field}` as never) : field;
  };
}

/** The value of a field as it reads: a state with its name, a kind in words. */
function useValueText() {
  const t = useTranslations('company.pending');
  const tc = useTranslations('company.common');
  const stateLabel = useStateLabel();
  return (field: string, value: string): string => {
    if (field === 'stateCode') return stateLabel(value);
    if (field === 'placeKind') return tc(`kind.${value}` as never);
    if (field === 'allowedMediaTypes') return value;
    if (field === 'overtimeDefaultClass') return t(`class.${value}` as never);
    if (field === 'overtimeRules.weeklyOffMoney') return t(`weeklyOffMoney.${value}` as never);
    if (field === 'overtimeRules.rateMultipleHundredths') return `${Number(value) / 100}×`;
    if (value === 'true') return t('yes');
    if (value === 'false') return t('no');
    return value;
  };
}

/** What a change does, field by field: the old value beside the new, a cleared field said so. */
export function ChangePreview({ change }: { change: Change }) {
  const t = useTranslations('company.pending');
  const label = useFieldLabel();
  const text = useValueText();
  if (change.preview.length === 0) return null;
  return (
    <Table label={t('previewLabel')} bordered={false} className="-mx-4 mb-4 max-w-none">
      <TableHead>
        <TableRow>
          <TableHeaderCell>{t('colField')}</TableHeaderCell>
          <TableHeaderCell>{t('colBefore')}</TableHeaderCell>
          <TableHeaderCell>{t('colAfter')}</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {change.preview.map((row) => (
          <TableRow key={row.field} className="align-top">
            <TableCell header className="whitespace-normal text-text-2">
              {label(row.field)}
            </TableCell>
            <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
              {row.before === null ? (
                <span className="text-text-2">{t('nothing')}</span>
              ) : (
                text(row.field, row.before)
              )}
            </TableCell>
            <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
              {row.after === null ? (
                <span className="text-negative-ink">{t('cleared')}</span>
              ) : (
                text(row.field, row.after)
              )}
              {row.sameAsShown && (
                <span className="block text-callout text-negative-ink">{t('sameAsShown')}</span>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** One change as a card: what it is, what it changes, and the decision where its turn comes. */
export function ChangeCard({ change, onDecided }: { change: Change; onDecided: () => void }) {
  const t = useTranslations('company.pending');
  return (
    <Card>
      <CardHeader
        title={change.label}
        subtitle={t(`kind.${change.kind}`)}
        action={<Badge tone="warning">{t('waiting')}</Badge>}
      />
      {change.reason && (
        <p className="mb-3 text-callout text-text-2">
          {t('reason')}: {change.reason}
        </p>
      )}
      <ChangePreview change={change} />
      {change.targetId &&
        change.preview.some((row) => row.field === 'logo' || row.field === 'letterhead') && (
          <WaitingPictures entityId={change.targetId} />
        )}
      {change.approvalRequestId && (
        <ApprovalPanel
          requestId={change.approvalRequestId}
          onDecided={onDecided}
          allowSendBack={false}
          rejectNeedsReason
        />
      )}
    </Card>
  );
}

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
  const waiting = changes.filter((c) => c.status === 'pending');
  if (waiting.length === 0) return null;
  return (
    <section aria-label={t('title')} className="mb-6 flex flex-col gap-4">
      <h2 className="text-title-2">{t('title')}</h2>
      {waiting.map((change) => (
        <ChangeCard key={change.id} change={change} onDecided={onDecided} />
      ))}
    </section>
  );
}
