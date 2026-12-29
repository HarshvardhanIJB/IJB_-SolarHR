'use client';

import {
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Page,
  PageHeader,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { useCan } from '../org/hooks';
import { useNs, useReturnFocus } from '../records/shared';
import { onDay, useVaultFail, VaultLinks, type Hold } from './shared';

/** The legal holds that stand: what they cover, who placed them and why. */
export function HoldsPage() {
  const t = useNs('vault.holds');
  const { can } = useCan();
  const [released, setReleased] = useState(false);
  const holds = trpc.vault.holds.list.useQuery({ includeReleased: released }, { retry: false });
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<VaultLinks can={can} inHeader />}
      />
      <Checkbox
        className="mb-4"
        checked={released}
        onCheckedChange={(value) => setReleased(value === true)}
        label={t('showReleased')}
      />
      {holds.isError && <LoadError query={holds} />}
      {holds.isLoading && <Skeleton className="h-40 w-full" rounded="card" />}
      {holds.data?.length === 0 && <EmptyState title={t('empty')} />}
      <ul className="flex flex-col gap-4">
        {(holds.data ?? []).map((hold) => (
          <HoldCard key={hold.id} hold={hold} mayAsk={can('vault.hold.place')} />
        ))}
      </ul>
    </Page>
  );
}

function HoldCard({ hold, mayAsk }: { hold: Hold; mayAsk: boolean }) {
  const t = useNs('vault.holds');
  const tk = useNs('vault.targets');
  const fail = useVaultFail();
  const utils = trpc.useUtils();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  useReturnFocus(asking);
  const release = trpc.vault.holds.requestRelease.useMutation({
    onSuccess: () => {
      setAsking(false);
      setReason('');
      toast({ title: t('releaseAsked'), tone: 'positive' });
      void utils.vault.holds.invalidate();
    },
    onError: fail,
  });
  return (
    <Card as="li" data-testid="hold">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-headline">
            {hold.label}
            <Badge tone="neutral" icon={false}>
              {tk(hold.targetKind)}
            </Badge>
          </p>
          <p className="text-body">{hold.reason}</p>
          <p className="text-callout text-text-2">
            {t('placed', { name: hold.placedByName, date: onDay(hold.placedAt) })}
          </p>
          {hold.releaseReason && (
            <p className="text-callout text-text-2">
              {t('releaseReason', { reason: hold.releaseReason })}
            </p>
          )}
          {hold.releasedAt && (
            <p className="text-callout text-text-2">
              {t('released', { name: hold.releasedByName ?? '', date: onDay(hold.releasedAt) })}
            </p>
          )}
        </div>
        {mayAsk && !hold.releasedAt && hold.releaseStatus === 'none' && (
          <Button onClick={() => setAsking(true)} data-testid="ask-release">
            {t('askRelease')}
          </Button>
        )}
      </div>
      {hold.releaseStatus === 'pending' && hold.releaseApprovalId && (
        <div className="mt-4">
          <ApprovalPanel
            requestId={hold.releaseApprovalId}
            onDecided={() => void utils.vault.holds.invalidate()}
            allowSendBack={false}
          />
        </div>
      )}
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent
          title={t('releaseTitle')}
          description={t('releaseBody')}
          footer={
            <Button
              variant="primary"
              loading={release.isPending}
              disabled={reason.trim().length < 5}
              onClick={() => release.mutate({ holdId: hold.id, reason: reason.trim() })}
            >
              {t('askRelease')}
            </Button>
          }
        >
          <Field label={t('why')} required>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
