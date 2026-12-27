'use client';

import {
  Avatar,
  Badge,
  Banner,
  DecisionBar,
  Page,
  PageHeader,
  Skeleton,
  formatDate,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { ApprovalDecisionBar } from '../hiring/approval-card';
import { NoAccess } from '../hiring/no-access';
import { LoadError } from '../load-error';
import { loose, OFFER_PATHS, stateTone, useApprovalTexts } from './hooks';
import { OfferRecord } from './offer-record';
import { ProposalBuilder } from './proposal-builder';
import { useUserActive } from '../../lib/user-activity';

/**
 * The offer of one application. For an application ready for an offer it opens the builder; once a
 * proposal has been submitted it shows the record (state, versions, history, approval and the next
 * action). A revision starts from the record and opens the builder on a new version.
 */
export function OfferWorkspace({ applicationId }: { applicationId: string }) {
  const t = useTranslations('offers.workspace');
  const ts = loose(useTranslations('offers.state'));
  const utils = trpc.useUtils();
  const approvalTexts = useApprovalTexts();
  const workspace = trpc.offers.draft.workspace.useQuery({ applicationId }, { retry: false });
  const active = useUserActive();
  const offer = trpc.offers.forApplication.useQuery(
    { applicationId },
    {
      retry: false,
      refetchInterval: (q) => {
        const current = q.state.data?.versions[0];
        // The worker is printing: an approved letter, or one with an approved new date.
        const printing =
          (current?.status === 'approved' &&
            ['queued', 'rendering'].includes(current.letterState)) ||
          ['approved', 'rendering'].includes(q.state.data?.extension?.status ?? '');
        return active && printing ? 3000 : false;
      },
    },
  );
  const [editing, setEditing] = useState(false);
  const approvalId = offer.data?.approval?.requestId;
  const approval = trpc.approvals.request.get.useQuery(
    { id: approvalId ?? '' },
    { enabled: Boolean(approvalId), retry: false },
  );
  const showDecision = Boolean(
    approval.data?.can.decide && approval.data.request.status === 'pending',
  );

  if (workspace.isLoading || offer.isLoading) {
    return (
      <Page>
        <Skeleton className="mb-6 h-16 w-1/2" />
        <Skeleton className="h-96 w-full" rounded="card" />
      </Page>
    );
  }
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(workspace))
    return (
      <Page>
        <LoadError query={workspace} />
      </Page>
    );
  if (workspace.isLoadingError || !workspace.data) return <NoAccess />;
  // Without the offer the page cannot tell "no offer yet" from a failed read: say so, never offer a blank builder.
  if (offer.isLoadingError)
    return (
      <Page>
        <LoadError query={offer} />
      </Page>
    );
  const ws = workspace.data;
  const o = offer.data ?? null;
  const builder = editing || !o || (o.state === 'draft' && o.can.edit);

  return (
    <Page>
      <PageHeader
        title={ws.application.candidateName}
        subtitle={t('subtitle', {
          opening: ws.application.openingTitle,
          number: ws.application.number,
        })}
        back={{ href: OFFER_PATHS.list, label: t('back') }}
        leading={<Avatar name={ws.application.candidateName} size="xl" />}
        meta={
          <>
            <span className="flex items-center gap-2" data-testid="seat-meta">
              <Badge>{ws.seat.gradeCode}</Badge>
              <span className="text-callout text-text-2">{ws.seat.title}</span>
            </span>
            {o && <Badge tone={stateTone[o.state]}>{ts(o.state)}</Badge>}
          </>
        }
      />
      {/* A refresh that failed leaves the offer on screen with the error above it. */}
      {workspace.isError && (
        <div className="mb-6">
          <LoadError query={workspace} />
        </div>
      )}
      {offer.isError && (
        <div className="mb-6">
          <LoadError query={offer} />
        </div>
      )}
      {/* Said before a send is refused: the lapse happens on its own, in the worker’s sweep. */}
      {o?.seatReleased && (
        <Banner tone="warning" title={t('seatReleased.title')} className="mb-6">
          {t('seatReleased.body', { date: formatDate(o.seatReleased.openUntil) })}
        </Banner>
      )}
      {builder && (!o || o.can.edit) ? (
        <ProposalBuilder
          workspace={ws}
          offer={o}
          onDone={() => {
            setEditing(false);
            void utils.offers.invalidate();
          }}
        />
      ) : o ? (
        <>
          <OfferRecord
            offer={o}
            deciding={showDecision}
            onEdit={() => setEditing(true)}
            onChanged={() => void utils.offers.invalidate()}
          />
          {o.approval && showDecision && (
            <DecisionBar>
              <ApprovalDecisionBar
                {...(o.figuresNoAccess
                  ? { approveBlocked: t('needsPayReader') }
                  : o.figuresToRead
                    ? { approveBlocked: t('readFiguresFirst') }
                    : {})}
                texts={approvalTexts}
                requestId={o.approval.requestId}
                onDecided={() => void utils.offers.invalidate()}
              />
            </DecisionBar>
          )}
        </>
      ) : (
        <Banner tone="warning" title={t('nothing')} />
      )}
    </Page>
  );
}
