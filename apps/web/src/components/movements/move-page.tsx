'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Page,
  PageHeader,
  PageSkeleton,
  toast,
} from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import { ApprovalActions } from '../records/approval-actions';
import { NoOtherApprover } from '../records/no-other-approver';
import { day, useErrorText, useFail, useNs } from '../records/shared';
import { LoadError } from '../load-error';
import { BeforeAfter, moveTone } from './shared';

export function MovePage({ movementId }: { movementId: string }) {
  const t = useNs('movements.record');
  const tk = useNs('movements.kind');
  const ts = useNs('movements.status');
  const tl = useNs('movements.letter');
  const te = useNs('records.errors.movements');
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const query = trpc.movements.get.useQuery({ movementId }, { retry: false });
  const withdraw = trpc.approvals.request.withdraw.useMutation();
  const resubmit = trpc.movements.resubmit.useMutation();
  const cancel = trpc.movements.cancel.useMutation();
  const [cancelling, setCancelling] = useState(false);
  const refresh = () => void utils.invalidate();

  if (query.isLoadingError)
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('back')} />;
  const move = query.data;
  const [failure, failureDate] =
    move.failureCode?.replace('errors.movements.', '').split('.') ?? [];

  return (
    <Page width="reading">
      <PageHeader
        back={{ href: '/staff/people/moves', label: t('back') }}
        title={`${tk(move.kind)}: ${move.personName}`}
        subtitle={t('effective', { date: day(move.effectiveOn) })}
        meta={
          <>
            <Badge tone={moveTone[move.status]}>{ts(move.status)}</Badge>
            {move.status === 'applied' && (
              <Badge tone={move.letter === 'acknowledged' ? 'positive' : 'neutral'}>
                {tl(move.letter)}
              </Badge>
            )}
            {move.payMarker === 'pending' && <Badge tone="warning">{t('payMarker')}</Badge>}
            {move.payMarker === 'handled' && <Badge tone="neutral">{t('payHandled')}</Badge>}
          </>
        }
      />
      {/* A refresh that failed leaves the move on screen with the error above it. */}
      {query.isError && (
        <div className="mb-6">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {failure && (
        <Banner tone="negative" title={t('failure')} className="mb-6">
          {te.has(failure) ? te(failure, failureDate ? { date: day(failureDate) } : {}) : ''}
        </Banner>
      )}
      {move.status === 'pending' && move.approvalRequestId && (
        <NoOtherApprover requestId={move.approvalRequestId} />
      )}
      <Card>
        <BeforeAfter before={move.before} after={move.after} />
      </Card>
      <Card className="mt-6">
        <CardHeader title={t('reason')} />
        {move.reason && <p className="text-body">{move.reason}</p>}
        {move.teamHandling && (
          <p className="mt-2 text-callout text-text-2">
            {move.teamHandling === 'stay'
              ? t('teamStay')
              : move.teamHandling === 'follow'
                ? t('teamFollow')
                : t('teamReassign', { name: move.teamManager ?? '—' })}
          </p>
        )}
        <p className="mt-2 text-callout text-text-2">
          {move.proposedBy && t('proposedBy', { name: move.proposedBy })}
          {move.approvedBy && ` · ${t('approvedBy', { name: move.approvedBy })}`}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {move.status === 'pending' && (
            <ApprovalActions entityType="movements.move" entityId={move.id} sendBack />
          )}
          {move.can.resubmit && (
            <Button
              variant="primary"
              loading={resubmit.isPending}
              onClick={() => resubmit.mutate({ movementId }, { onSuccess: refresh, onError: fail })}
            >
              {t('resubmit')}
            </Button>
          )}
          {move.can.withdraw && move.approvalRequestId && (
            <Button
              loading={withdraw.isPending}
              onClick={() =>
                withdraw.mutate(
                  { id: move.approvalRequestId! },
                  { onSuccess: refresh, onError: fail },
                )
              }
            >
              {t('withdraw')}
            </Button>
          )}
          {move.can.cancel && (
            <Button variant="destructive" onClick={() => setCancelling(true)}>
              {t('cancel')}
            </Button>
          )}
        </div>
      </Card>
      <ReasonDialog
        open={cancelling}
        onOpenChange={setCancelling}
        title={t('cancelTitle')}
        label={t('reason')}
        confirm={t('cancel')}
        destructive
        loading={cancel.isPending}
        onConfirm={(reason) =>
          cancel.mutate(
            { movementId, reason },
            {
              onSuccess: () => {
                setCancelling(false);
                toast({ title: ts('cancelled') });
                refresh();
              },
              onError: fail,
            },
          )
        }
      />
    </Page>
  );
}
