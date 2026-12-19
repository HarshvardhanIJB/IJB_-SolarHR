'use client';

import { Button, Card, Page, PageHeader, PageSkeleton } from '@solarhr/ui';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { ApprovalActions } from '../records/approval-actions';
import { NoOtherApprover } from '../records/no-other-approver';
import { money, useErrorText, useNs } from '../records/shared';
import { LoadError } from '../load-error';

/** Where a second person decides a retire or write-off request. */
export function WriteOffPage({ writeOffId }: { writeOffId: string }) {
  const t = useNs('assets.record');
  const ts = useNs('assets.status');
  const errorText = useErrorText();
  const lookup = trpc.assets.register.writeOffAsset.useQuery({ writeOffId }, { retry: false });
  const assetId = lookup.data?.assetId;
  const asset = trpc.assets.register.get.useQuery(
    { assetId: assetId! },
    { enabled: Boolean(assetId), retry: false },
  );
  const failed = lookup.isLoadingError ? lookup : asset.isLoadingError ? asset : null;
  if (failed)
    return (
      <Page width="reading">
        <LoadError query={failed} title={errorText(failed.error)} />
      </Page>
    );
  if (!asset.data) return <PageSkeleton kind="record" label={t('history')} />;
  return (
    <Page width="reading">
      <PageHeader title={`${asset.data.name} (${asset.data.tag})`} />
      {asset.data.writeOff?.approvalRequestId && (
        <NoOtherApprover requestId={asset.data.writeOff.approvalRequestId} takeBack />
      )}
      <Card padding="lg">
        {asset.data.writeOff ? (
          <>
            <p className="text-body">
              {t('waiting', { status: ts(asset.data.writeOff.toStatus) })}
            </p>
            <p className="mt-2 text-callout text-text-2">
              {t('reasonGiven', { reason: asset.data.writeOff.reason })}
            </p>
            {asset.data.writeOff.recoveryPaise !== null && (
              <p className="mt-2 text-body" data-testid="write-off-recovery">
                {t('recovery', { amount: money(asset.data.writeOff.recoveryPaise) })}
              </p>
            )}
          </>
        ) : (
          <p className="text-body">{ts(asset.data.status)}</p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <ApprovalActions entityType="assets.write_off" entityId={writeOffId} />
          <Button asChild>
            <Link href={`/staff/assets/${asset.data.id}`}>{t('open')}</Link>
          </Button>
        </div>
      </Card>
    </Page>
  );
}
