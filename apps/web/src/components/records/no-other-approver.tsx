'use client';

import { Banner, Button } from '@solarhr/ui';
import { trpc } from '../../trpc/client';
import { useFail, useNs } from './shared';

/**
 * The approval engine's "no one else can approve this" state, on the record's own screen: the only
 * person who could decide is the one the request is about. `takeBack` adds the way out where the
 * screen has no withdraw button of its own. `unassigned` is the service saying nobody is there to
 * decide where the engine does not flag it (a request about one's own record).
 */
export function NoOtherApprover({
  requestId,
  takeBack = false,
  unassigned = false,
}: {
  requestId: string;
  takeBack?: boolean;
  unassigned?: boolean;
}) {
  const t = useNs('home.inbox.detail');
  const td = useNs('records.decide');
  const fail = useFail();
  const utils = trpc.useUtils();
  const detail = trpc.approvals.request.get.useQuery({ id: requestId }, { retry: false });
  const withdraw = trpc.approvals.request.withdraw.useMutation();
  const flagged = detail.data?.noOtherApprover ?? false;
  if (!flagged && !unassigned) return null;
  return (
    <div className="mb-6 space-y-2" data-testid="no-other-approver">
      <Banner tone="warning" title={t('noOtherApproverTitle')}>
        {flagged ? t('noOtherApproverBody') : td('nobodyBody')}
      </Banner>
      {takeBack && detail.data?.can.withdraw && (
        <Button
          loading={withdraw.isPending}
          onClick={() =>
            withdraw.mutate(
              { id: requestId },
              { onSuccess: () => void utils.invalidate(), onError: fail },
            )
          }
        >
          {td('takeBack')}
        </Button>
      )}
    </div>
  );
}
