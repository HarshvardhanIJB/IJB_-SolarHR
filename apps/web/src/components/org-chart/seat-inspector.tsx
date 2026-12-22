'use client';

import {
  Badge,
  Banner,
  Button,
  DescriptionList,
  GradePill,
  Skeleton,
  formatDate,
} from '@solarhr/ui';
import type { ChartNode } from '@solarhr/module-org/chart';
import { ExternalLink, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { useErrorText } from '../org/hooks';
import type { SeatActions } from './seat-card';

/**
 * The inspector for a selected seat: the position summary, the holder (phone masked unless the
 * viewer may see it), the line upward, and the actions the chart offers on it.
 */
export function SeatInspector({
  node,
  parent,
  asOf,
  departmentName,
  canManage,
  reportsCount,
  actions,
}: {
  node: ChartNode;
  parent: ChartNode | null;
  asOf: string | undefined;
  departmentName: string;
  canManage: boolean;
  reportsCount: number;
  actions: Pick<SeatActions, 'hire' | 'move' | 'confirmLine'>;
}) {
  const t = useTranslations('org.chart.inspector');
  const ts = useTranslations('org.chart.seat');
  const errorText = useErrorText();
  const position = trpc.org.positions.get.useQuery(
    { id: node.id, ...(asOf ? { asOf } : {}) },
    { retry: false, enabled: !node.context },
  );
  const p = position.data;
  const editable = canManage && !node.context;
  return (
    <div className="flex flex-col gap-5" data-testid="seat-inspector">
      <div className="flex flex-wrap items-center gap-2">
        <GradePill grade={node.gradeCode} />
        <Badge tone={node.vacant ? 'warning' : node.status === 'active' ? 'positive' : 'neutral'}>
          {node.vacant ? ts('vacant') : ts(`status.${node.status}`)}
        </Badge>
        {node.pending && <Badge tone="warning">{ts('pending')}</Badge>}
        {node.inferred && <Badge>{ts('inferredShort')}</Badge>}
      </div>
      {node.context && (
        <Banner tone="info" title={t('contextTitle')}>
          {t('contextBody')}
        </Banner>
      )}
      {position.isError && !node.context && (
        <LoadError query={position} title={t('failed')}>
          {errorText(position.error)}
        </LoadError>
      )}
      <DescriptionList
        columns={1}
        items={[
          { label: t('title'), value: node.title },
          { label: t('code'), value: <span className="num">{node.code}</span> },
          { label: t('department'), value: departmentName },
          {
            label: t('holder'),
            value: node.vacant ? (
              <span className="text-text-2">{ts('vacant')}</span>
            ) : p?.holder ? (
              p.holder.fullName
            ) : node.holderName ? (
              node.holderName
            ) : (
              <span className="text-text-2">{node.holderPersonId ? ts('holderHidden') : '—'}</span>
            ),
          },
          ...(p?.holder
            ? [
                {
                  label: t('holderSince'),
                  value: formatDate(p.holder.startDate),
                },
                { label: t('email'), value: p.holder.workEmail ?? '—' },
                {
                  label: t('phone'),
                  value: p.holder.phone ? (
                    <span data-testid="inspector-phone" className="num">
                      {p.holder.phone}
                      {p.holder.phoneMasked && (
                        <span className="ml-2 text-caption text-text-2">{t('masked')}</span>
                      )}
                    </span>
                  ) : (
                    '—'
                  ),
                },
              ]
            : []),
          {
            label: t('reportsTo'),
            value: parent
              ? [parent.title, parent.holderName].filter(Boolean).join(' · ')
              : t('top'),
          },
          { label: t('directReports'), value: <span className="num">{reportsCount}</span> },
        ]}
      />
      {node.inferred && (
        <Banner tone="warning" title={t('inferredTitle')}>
          {t('inferredBody')}
        </Banner>
      )}
      {node.pending?.approvalRequestId && (
        <div data-testid="inspector-approval">
          <p className="mb-2 text-callout text-text-2">
            {t('pendingFrom', { date: formatDate(node.pending.effectiveFrom) })}
          </p>
          <ApprovalPanel requestId={node.pending.approvalRequestId} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {node.vacant && editable && (
          <Button variant="primary" leading={<UserPlus />} onClick={() => actions.hire(node.id)}>
            {ts('actions.hire')}
          </Button>
        )}
        {editable && !node.pending && (
          <Button onClick={() => actions.move(node.id)}>{ts('actions.move')}</Button>
        )}
        {editable && node.inferred && (
          <Button onClick={() => actions.confirmLine(node.id)}>{ts('actions.confirm')}</Button>
        )}
        {!node.context && (
          <Button asChild leading={<ExternalLink />}>
            <Link href={`/staff/organisation/positions/${node.id}`}>{t('fullRecord')}</Link>
          </Button>
        )}
      </div>
      {position.isLoading && !node.context && <Skeleton className="h-8" />}
    </div>
  );
}
