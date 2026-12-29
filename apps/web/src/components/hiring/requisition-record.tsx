'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  GradePill,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Page,
  PageSkeleton,
  RecordPage,
  TabPanel,
  formatDate,
  formatMoney,
  toast,
} from '@solarhr/ui';
import { MoreHorizontal, Pencil, Send } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { RECORD_COLUMNS, RecordSection } from '../org/record-section';
import { ApprovalCard, ApprovalDecisionBar } from './approval-card';
import {
  openingTone,
  requisitionTone,
  SECTION_PATHS,
  useHiringErrorText,
  useLookups,
} from './hooks';
import { NoAccess } from './no-access';
import { ReasonDialog } from './reason-dialog';

type Ask = 'cancel' | 'close' | 'hold' | 'fill' | 'submit' | null;

/** Requisition record: what is asked for, the seat, the approval trail and (for approvers) the decision. */
export function RequisitionRecord({ id }: { id: string }) {
  const t = useTranslations('hiring.requisition');
  const tl = useTranslations('hiring.requisitions');
  const router = useRouter();
  const errorText = useHiringErrorText();
  const lookups = useLookups();
  const utils = trpc.useUtils();
  const query = trpc.hiring.requisitions.get.useQuery({ id }, { retry: false });
  const [ask, setAsk] = useState<Ask>(null);

  const refresh = () => {
    void utils.hiring.invalidate();
    void utils.approvals.invalidate();
  };
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const done = (title: string) => () => {
    setAsk(null);
    toast({ title, tone: 'positive' });
    refresh();
  };
  const submit = trpc.hiring.requisitions.submit.useMutation({
    onSuccess: done(t('sent')),
    onError,
  });
  const cancel = trpc.hiring.requisitions.cancel.useMutation({
    onSuccess: done(t('cancelled')),
    onError,
  });
  const close = trpc.hiring.requisitions.close.useMutation({
    onSuccess: done(t('closed')),
    onError,
  });
  const hold = trpc.hiring.requisitions.hold.useMutation({ onSuccess: done(t('held')), onError });
  const resume = trpc.hiring.requisitions.resume.useMutation({
    onSuccess: done(t('resumed')),
    onError,
  });
  const fill = trpc.hiring.requisitions.markFilled.useMutation({
    onSuccess: done(t('filled')),
    onError,
  });
  const createOpening = trpc.hiring.openings.create.useMutation({
    onSuccess: (opening) => {
      refresh();
      router.push(`${SECTION_PATHS.openings}/${opening.id}`);
    },
    onError,
  });

  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(query))
    return (
      <Page>
        <LoadError query={query} />
      </Page>
    );
  if (query.isLoadingError || !query.data) {
    const forbidden = query.error?.data?.code === 'FORBIDDEN';
    return (
      <Page>
        {forbidden ? (
          <NoAccess />
        ) : (
          <Card>
            <EmptyState
              illustration="search"
              title={t('notFoundTitle')}
              description={t('notFoundBody')}
              action={
                <Button asChild>
                  <Link href={SECTION_PATHS.requisitions}>{t('back')}</Link>
                </Button>
              }
            />
          </Card>
        )}
      </Page>
    );
  }
  const r = query.data;
  const range = `${formatMoney(BigInt(r.budgetMinPaise))} – ${formatMoney(BigInt(r.budgetMaxPaise))}`;
  const none = <span className="text-text-2">—</span>;
  const showDecision = r.awaitingMe && r.state === 'submitted' && r.approvalRequestId;
  const menuItems = [
    r.can.hold && { id: 'hold', label: t('actions.hold') },
    r.can.resume && { id: 'resume', label: t('actions.resume') },
    r.can.fill && { id: 'fill', label: t('actions.fill') },
    r.can.close && { id: 'close', label: t('actions.close'), destructive: true },
    r.can.cancel && { id: 'cancel', label: t('actions.cancel'), destructive: true },
  ].filter(Boolean) as { id: string; label: string; destructive?: boolean }[];
  const pick = (action: string) => {
    if (action === 'resume') resume.mutate({ id });
    else setAsk(action as Ask);
  };

  return (
    <>
      <RecordPage
        notice={query.isError ? <LoadError query={query} /> : undefined}
        header={{
          title: r.title,
          subtitle: (
            <>
              <span className="code">{r.number}</span>
              {lookups.department(r.departmentId) && ` · ${lookups.department(r.departmentId)}`}
            </>
          ),
          meta: (
            <>
              <GradePill grade={r.gradeCode} />
              <span data-testid="requisition-state">
                <Badge tone={requisitionTone[r.state]}>{tl(`states.${r.state}`)}</Badge>
              </span>
              <span className="text-callout text-text-2">{t(`reason.${r.reason}`)}</span>
            </>
          ),
          back: { href: SECTION_PATHS.requisitions, label: t('back') },
          actions: (
            <>
              {r.can.submit && (
                <Button
                  variant="primary"
                  leading={<Send />}
                  loading={submit.isPending}
                  onClick={() => submit.mutate({ id })}
                >
                  {t('actions.submit')}
                </Button>
              )}
              {r.can.edit && (
                <Button asChild leading={<Pencil />}>
                  <Link href={`${SECTION_PATHS.requisitions}/${id}/edit`}>{t('actions.edit')}</Link>
                </Button>
              )}
              {r.can.createOpening && (
                <Button
                  variant="primary"
                  loading={createOpening.isPending}
                  onClick={() => createOpening.mutate({ requisitionId: id })}
                >
                  {t('actions.createOpening')}
                </Button>
              )}
              {r.openingId && (
                <Button asChild>
                  <Link href={`${SECTION_PATHS.openings}/${r.openingId}`}>
                    {t('actions.openOpening')}
                  </Link>
                </Button>
              )}
              {menuItems.length > 0 && (
                <Menu>
                  <MenuTrigger asChild>
                    <Button aria-label={t('actions.more')} className="w-9 px-0">
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </MenuTrigger>
                  <MenuContent>
                    {menuItems.map((item) => (
                      <MenuItem
                        key={item.id}
                        destructive={item.destructive ?? false}
                        onSelect={() => pick(item.id)}
                      >
                        {item.label}
                      </MenuItem>
                    ))}
                  </MenuContent>
                </Menu>
              )}
            </>
          ),
        }}
        tabs={[
          { value: 'overview', label: t('tabs.overview') },
          { value: 'seat', label: t('tabs.seat') },
        ]}
        aside={
          <>
            {r.approvalRequestId ? (
              <ApprovalCard requestId={r.approvalRequestId} />
            ) : (
              <RecordSection title={t('approval')}>
                <p className="text-callout text-text-2">{t('notSubmitted')}</p>
              </RecordSection>
            )}
            {r.openingId && (
              <RecordSection title={t('opening')}>
                <Badge tone={openingTone[(r.openingStatus ?? 'draft') as keyof typeof openingTone]}>
                  {t(`openingStatus.${(r.openingStatus ?? 'draft') as 'draft'}`)}
                </Badge>
              </RecordSection>
            )}
          </>
        }
        decisionBar={
          showDecision ? (
            <ApprovalDecisionBar requestId={r.approvalRequestId!} onDecided={refresh} />
          ) : undefined
        }
      >
        <TabPanel value="overview">
          <div>
            {r.returnedComment && r.state === 'draft' && (
              <div data-testid="returned-comment" className="mb-4">
                <Banner tone="warning" title={t('returnedTitle')}>
                  {r.returnedComment}
                </Banner>
              </div>
            )}
            {r.seatFlag && (
              <div data-testid="seat-flag" className="mb-4">
                <Banner tone="warning" title={t('flagTitle')}>
                  {t(`flag.${r.seatFlag}`)}
                </Banner>
              </div>
            )}
            {r.newSeatStatus && r.newSeatStatus !== 'approved' && !r.positionId && (
              <Banner tone="info" title={t('newSeatTitle')} className="mb-4">
                {t('newSeatBody')}
              </Banner>
            )}
            <RecordSection title={t('request')}>
              <DescriptionList
                columns={2}
                className={RECORD_COLUMNS}
                items={[
                  { label: t('fields.budget'), value: <span className="num">{range}</span> },
                  {
                    label: t('fields.target'),
                    value: <span className="num">{formatDate(r.targetJoinDate)}</span>,
                  },
                  { label: t('fields.hiringManager'), value: r.hiringManager?.name || none },
                  { label: t('fields.recruiter'), value: r.recruiter?.name || none },
                  { label: t('fields.createdBy'), value: r.createdByName ?? none },
                ]}
              />
            </RecordSection>
            <RecordSection title={t('fields.justification')}>
              <p className="max-w-[75ch] whitespace-pre-wrap text-body">
                {r.justification || t('noJustification')}
              </p>
            </RecordSection>
            {r.closeReason && (
              <RecordSection title={t('fields.closeReason')}>
                <p className="text-body">{r.closeReason}</p>
              </RecordSection>
            )}
          </div>
        </TabPanel>
        <TabPanel value="seat">
          <RecordSection title={t('seatFromPosition')} subtitle={t('seatNote')}>
            <DescriptionList
              columns={2}
              className={RECORD_COLUMNS}
              items={[
                { label: t('fields.seat'), value: r.positionCode ?? t('proposedSeat') },
                { label: t('fields.department'), value: lookups.department(r.departmentId) },
                { label: t('fields.grade'), value: <GradePill grade={r.gradeCode} /> },
                { label: t('fields.entity'), value: lookups.entityName(r.legalEntityId) || none },
                { label: t('fields.location'), value: lookups.location(r.locationId) || none },
                {
                  label: t('fields.costCentre'),
                  value: lookups.costCentre(r.costCentreId) || none,
                },
                {
                  label: t('fields.reason'),
                  value:
                    r.reason === 'replacement' ? (
                      <span>
                        {t('reason.replacement')}
                        {r.replacedLeftOn
                          ? ` · ${t('left', { date: formatDate(r.replacedLeftOn) })}`
                          : ''}
                      </span>
                    ) : (
                      t('reason.new_seat')
                    ),
                },
                { label: t('fields.replaces'), value: r.replaces?.name ?? none },
              ]}
            />
            {r.positionId && (
              <Button asChild className="mt-4">
                <Link href={`/staff/organisation/positions/${r.positionId}`}>{t('openSeat')}</Link>
              </Button>
            )}
          </RecordSection>
        </TabPanel>
      </RecordPage>

      <ConfirmDialog
        open={ask === 'hold'}
        onOpenChange={(o) => !o && setAsk(null)}
        title={t('confirm.holdTitle')}
        description={t('confirm.holdBody')}
        confirmLabel={t('actions.hold')}
        onConfirm={() => hold.mutate({ id })}
      />
      <ConfirmDialog
        open={ask === 'fill'}
        onOpenChange={(o) => !o && setAsk(null)}
        title={t('confirm.fillTitle')}
        description={t('confirm.fillBody')}
        confirmLabel={t('actions.fill')}
        onConfirm={() => fill.mutate({ id })}
      />
      <ReasonDialog
        open={ask === 'cancel'}
        onOpenChange={(o) => !o && setAsk(null)}
        title={t('confirm.cancelTitle')}
        description={t('confirm.cancelBody')}
        confirmLabel={t('actions.cancel')}
        destructive
        pending={cancel.isPending}
        onConfirm={(reason) => cancel.mutate({ id, reason })}
      />
      <ReasonDialog
        open={ask === 'close'}
        onOpenChange={(o) => !o && setAsk(null)}
        title={t('confirm.closeTitle')}
        description={t('confirm.closeBody')}
        confirmLabel={t('actions.close')}
        destructive
        pending={close.isPending}
        onConfirm={(reason) => close.mutate({ id, reason })}
      />
    </>
  );
}
