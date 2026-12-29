'use client';

import { Badge, Button, Card, EmptyState, Page, PageHeader, Skeleton } from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { useCan } from '../org/hooks';
import { openLink, useNs } from '../records/shared';
import { ExportDialog } from './export-dialog';
import { onDay, useVaultFail, VaultLinks, type ExportView } from './shared';

const tones: Record<string, 'positive' | 'negative' | 'accent' | 'neutral'> = {
  ready: 'positive',
  failed: 'negative',
  rejected: 'negative',
  pending: 'accent',
  approved: 'accent',
  running: 'accent',
};

/** Bundles asked for: who asked, why, what a second user decided, and the download. */
export function ExportsPage() {
  const t = useNs('vault.exports');
  const { can } = useCan();
  const list = trpc.vault.exports.list.useQuery(undefined, {
    retry: false,
    // Look again while the worker may still be making one.
    refetchInterval: (query) =>
      query.state.data?.some((row) => row.status === 'approved' || row.status === 'running')
        ? 5_000
        : false,
  });
  const [asking, setAsking] = useState(false);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          can('vault.export.request') ? (
            <Button variant="primary" onClick={() => setAsking(true)} data-testid="ask-period">
              {t('askPeriod')}
            </Button>
          ) : undefined
        }
        tabs={<VaultLinks can={can} inHeader />}
      />
      {list.isError && <LoadError query={list} />}
      {list.isLoading && <Skeleton className="h-40 w-full" rounded="card" />}
      {list.data?.length === 0 && <EmptyState title={t('empty')} />}
      <ul className="flex flex-col gap-4">
        {(list.data ?? []).map((row) => (
          <ExportCard key={row.id} row={row} />
        ))}
      </ul>
      <ExportDialog open={asking} onClose={() => setAsking(false)} />
    </Page>
  );
}

function ExportCard({ row }: { row: ExportView }) {
  const t = useNs('vault.exports');
  const ts = useNs('vault.exportStatus');
  const tg = useNs('vault.omittedGroups');
  const te = useNs('vault.errors');
  const fail = useVaultFail();
  const utils = trpc.useUtils();
  const download = trpc.vault.exports.download.useMutation({ onSuccess: openLink, onError: fail });
  const omitted = Object.entries(row.omitted);
  const errorKey = row.errorCode?.replace(/^errors\./, '').replace('.', '_');
  return (
    <Card as="li" data-testid="export">
      <p className="flex flex-wrap items-center gap-2 text-headline">
        {row.label}
        <Badge tone={tones[row.status] ?? 'neutral'}>{ts(row.status)}</Badge>
        {row.inFull && <Badge tone="warning">{t('inFull')}</Badge>}
      </p>
      <p className="text-body">{row.reason}</p>
      <p className="text-callout text-text-2">
        {t('asked', { name: row.requestedByName, date: onDay(row.createdAt) })}
      </p>
      {Object.keys(row.listed).length > 0 && (
        <p className="text-callout text-text-2" data-testid="export-listed">
          {t('listed', {
            count: Object.values(row.listed).reduce((sum, one) => sum + one.count, 0),
            list: Object.entries(row.listed)
              .map(([group, one]) => `${tg(group)} ${one.count} (${one.kinds.join(', ')})`)
              .join('; '),
          })}
        </p>
      )}
      {row.withheld > 0 && (
        <p className="text-callout text-text-2">{t('withheld', { count: row.withheld })}</p>
      )}
      {row.gone > 0 && <p className="text-callout text-text-2">{t('gone', { count: row.gone })}</p>}
      {row.status === 'ready' && row.expiresAt && (
        <p className="text-callout text-text-2">
          {t('contents', { count: row.files, date: onDay(row.expiresAt) })}
        </p>
      )}
      {omitted.length > 0 && (
        <p className="text-callout text-text-2">
          {t('omitted', {
            list: omitted.map(([group, count]) => `${tg(group)} ${count}`).join(', '),
          })}
        </p>
      )}
      {errorKey && (
        <p className="text-callout text-negative" role="alert">
          {te.has(errorKey) ? te(errorKey) : te('generic')}
        </p>
      )}
      {row.status === 'ready' && row.mine && (
        <div className="mt-3 flex flex-wrap gap-2">
          {row.parts.map((part) => (
            <Button
              key={part.part}
              leading={<Download aria-hidden="true" />}
              loading={download.isPending}
              onClick={() => download.mutate({ exportId: row.id, part: part.part })}
              data-testid={`download-${part.part}`}
            >
              {row.parts.length === 1 ? t('download') : t('downloadPart', { part: part.part })}
            </Button>
          ))}
        </div>
      )}
      {row.status === 'pending' && row.approvalRequestId && (
        <div className="mt-4">
          <ApprovalPanel
            requestId={row.approvalRequestId}
            onDecided={() => void utils.vault.exports.invalidate()}
            allowSendBack={false}
          />
        </div>
      )}
    </Card>
  );
}
