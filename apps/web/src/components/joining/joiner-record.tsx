'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Page,
  PageHeader,
  RadioGroup,
  Select,
  Skeleton,
  Tag,
  Timeline,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Check, ChevronDown, CircleAlert, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { LoadError } from '../load-error';
import { trpc } from '../../trpc/client';
import { ApprovalCard, ApprovalDecisionBar } from '../hiring/approval-card';
import { NoAccess } from '../hiring/no-access';
import { Dated, DATE_TOKEN } from './dated';
import { ReasonDialog } from './reason-dialog';
import { JoiningSectionNav } from './nav';
import {
  clock,
  JOINING_PATHS,
  statusTone,
  useCan,
  useJoiningError,
  useT,
  type JoiningRecord,
  type TaskItem,
} from './hooks';

/*
 * One joiner for HR (ONB-08, ONB-09): the tasks and who they wait on, the policies, the joining report
 * and the conversion with its preconditions in plain words. Everything already known from the offer,
 * the onboarding case and the person record is shown, never asked again.
 */

export function JoinerRecordPage({ joiningId }: { joiningId: string }) {
  const t = useT('record');
  const query = trpc.joining.get.useQuery({ joiningId }, { retry: false });
  if (query.isLoading)
    return (
      <Page>
        <Skeleton className="mb-6 h-10 w-1/2" />
        <Skeleton className="h-96 w-full" rounded="card" />
      </Page>
    );
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  if (query.isLoadingError || !query.data) {
    return (
      <Page>
        <Card>
          <EmptyState
            illustration="inbox"
            title={t('loadFailedTitle')}
            description={t('loadFailedBody')}
          />
        </Card>
      </Page>
    );
  }
  // A refresh that failed keeps the record on screen, with the error above it.
  const failed = query.isError ? (
    <LoadError query={query} title={t('loadFailedTitle')}>
      {t('loadFailedBody')}
    </LoadError>
  ) : null;
  return <Record view={query.data} failed={failed} />;
}

type Dialogs =
  | null
  | 'postpone'
  | 'didNotJoin'
  | 'undoDidNotJoin'
  | 'arrangements'
  | 'buddy'
  | 'report'
  | 'convert';

function Record({ view, failed }: { view: JoiningRecord; failed: ReactNode }) {
  const t = useT('record');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const refresh = () => void utils.joining.invalidate();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const ok = (key: string) => () => {
    setDialog(null);
    toast({ title: t(key), tone: 'positive' });
    refresh();
  };
  const preparing = view.status === 'preparing';
  const manage = view.can.manage && preparing;

  const postponed = trpc.joining.postpone.useMutation({
    onSuccess: ok('postponedToast'),
    onError: fail,
  });
  const didNot = trpc.joining.didNotJoin.useMutation({
    onSuccess: ok('didNotJoinToast'),
    onError: fail,
  });
  const undo = trpc.joining.undoDidNotJoin.useMutation({
    onSuccess: ok('undoDidNotJoinToast'),
    onError: fail,
  });
  const [newDate, setNewDate] = useState<string | null>(null);

  return (
    <Page>
      {failed}
      <PageHeader
        title={view.name}
        subtitle={`${view.positionTitle} · ${view.departmentName}${view.locationName ? ` · ${view.locationName}` : ''}`}
        actions={
          manage ? (
            <Menu>
              <MenuTrigger asChild>
                <Button trailing={<ChevronDown aria-hidden="true" />} data-testid="record-actions">
                  {t('actions')}
                </Button>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem onSelect={() => setDialog('arrangements')}>{t('arrangements')}</MenuItem>
                <MenuItem onSelect={() => setDialog('buddy')}>{t('chooseBuddy')}</MenuItem>
                <MenuItem onSelect={() => setDialog('postpone')}>{t('postpone')}</MenuItem>
                <MenuItem onSelect={() => setDialog('didNotJoin')}>{t('didNotJoin')}</MenuItem>
              </MenuContent>
            </Menu>
          ) : view.can.manage && view.status === 'did_not_join' ? (
            // Who may still undo it, and until when, the server says.
            <Button onClick={() => setDialog('undoDidNotJoin')} data-testid="undo-did-not-join">
              {t('undoDidNotJoin')}
            </Button>
          ) : undefined
        }
        tabs={<JoiningSectionNav inHeader />}
      />
      {view.status === 'did_not_join' && (
        <Banner tone="info" title={t('didNotJoinBanner')} className="mb-6">
          {view.didNotJoinReason}
        </Banner>
      )}
      {view.status === 'joined' && (
        <Banner tone="positive" title={t('joinedBanner')} className="mb-6">
          {t('joinedBody')}
        </Banner>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <TasksCard view={view} manage={manage} />
          <PoliciesCard view={view} />
          <JoiningDayCard view={view} manage={manage} onOpen={setDialog} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <DetailsCard view={view} />
          <HistoryCard view={view} />
        </div>
      </div>

      <ReasonDialog
        open={dialog === 'postpone'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('postponeTitle')}
        description={t('postponeBody')}
        label={t('reasonLabel')}
        confirm={t('postpone')}
        loading={postponed.isPending}
        extra={
          <Field label={t('newDate')}>
            <DatePicker
              value={newDate}
              onValueChange={setNewDate}
              min={view.today}
              today={view.today}
              aria-label={t('newDate')}
            />
          </Field>
        }
        onConfirm={(reason) => newDate && postponed.mutate({ joiningId: view.id, newDate, reason })}
      />
      <ReasonDialog
        open={dialog === 'didNotJoin'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('didNotJoinTitle')}
        description={t('didNotJoinBody')}
        label={t('reasonLabel')}
        confirm={t('didNotJoin')}
        destructive
        loading={didNot.isPending}
        onConfirm={(reason) => didNot.mutate({ joiningId: view.id, reason })}
      />
      <ReasonDialog
        open={dialog === 'undoDidNotJoin'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t('undoDidNotJoinTitle')}
        description={t('undoDidNotJoinBody')}
        label={t('reasonLabel')}
        confirm={t('undoDidNotJoin')}
        loading={undo.isPending}
        onConfirm={(reason) => undo.mutate({ joiningId: view.id, reason })}
      />
      <ArrangementsDialog
        view={view}
        open={dialog === 'arrangements'}
        onClose={() => setDialog(null)}
      />
      <BuddyDialog view={view} open={dialog === 'buddy'} onClose={() => setDialog(null)} />
      <ReportDialog view={view} open={dialog === 'report'} onClose={() => setDialog(null)} />
      <ConvertDialog view={view} open={dialog === 'convert'} onClose={() => setDialog(null)} />
    </Page>
  );
}

// ----------------------------------------------------------------------------------- details

function DetailsCard({ view }: { view: JoiningRecord }) {
  const t = useT('record');
  const tob = useT('onboardingStatus');
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-0.5 py-2">
      <dt className="text-caption text-text-2">{label}</dt>
      <dd className="text-body">{value ?? '—'}</dd>
    </div>
  );
  return (
    <Card padding="md">
      <CardHeader title={t('detailsTitle')} />
      <dl className="divide-y divide-border">
        {row(
          t('joiningDate'),
          <span data-testid="joining-date">
            <span className="num">{formatDate(view.joiningDate)}</span>
            {view.postponedTimes > 0 && (
              <span className="ml-2 text-callout text-text-2">
                <Dated text={t('wasOn', { date: DATE_TOKEN })} date={view.originalJoiningDate} />
              </span>
            )}
          </span>,
        )}
        {row(
          t('reportsAt'),
          view.arrangements.place
            ? `${view.arrangements.place}${view.arrangements.time ? `, ${clock(view.arrangements.time)}` : ''}`
            : null,
        )}
        {row(t('askFor'), view.arrangements.contactName)}
        {row(t('grade'), view.gradeLabel)}
        {row(
          t('manager'),
          view.manager ? (
            <span>
              {view.manager.name}
              {!view.manager.hasLogin && (
                <span className="ml-2 text-callout text-text-2">{t('noLogin')}</span>
              )}
            </span>
          ) : (
            t('noManager')
          ),
        )}
        {row(t('buddy'), view.buddy?.name ?? t('noBuddy'))}
        {row(
          t('onboarding'),
          view.onboarding ? (
            <span className="flex flex-col gap-1">
              <span>
                {tob(view.onboarding.status)} · {view.onboarding.itemsAccepted}/
                {view.onboarding.itemsTotal}
              </span>
              <Link
                href={`/staff/hiring/onboarding/${view.onboarding.caseId}`}
                className="inline-flex items-center gap-1 text-callout text-accent-ink"
              >
                {t('openOnboarding')} <ExternalLink className="size-3.5" aria-hidden="true" />
              </Link>
            </span>
          ) : null,
        )}
      </dl>
    </Card>
  );
}

function HistoryCard({ view }: { view: JoiningRecord }) {
  const t = useT('record');
  const te = useT('events');
  return (
    <Card padding="md" data-testid="history">
      <CardHeader title={t('historyTitle')} />
      <Timeline
        items={view.events.map((e, i) => ({
          id: `${i}`,
          title: te(te.has(e.kind) ? e.kind : 'other', {
            actor: e.actorName ?? te('system'),
            joiner: view.name,
            task: e.names.task ?? te('aTask'),
            assignee: e.names.assignee ?? te('aPerson'),
            buddy: e.names.buddy ?? te('aPerson'),
            policy: e.names.policy ?? te('aPolicy'),
          }),
          time: formatDate(e.at.slice(0, 10)),
          ...(e.reason ? { body: e.reason } : {}),
        }))}
      />
    </Card>
  );
}

// -------------------------------------------------------------------------------------- tasks

function TasksCard({ view, manage }: { view: JoiningRecord; manage: boolean }) {
  const t = useT('record');
  const tt = useT('tasks');
  const to = useT('owners');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [target, setTarget] = useState<{
    task: TaskItem;
    kind: 'done' | 'notNeeded' | 'reassign';
  } | null>(null);
  const [assignee, setAssignee] = useState('');
  const staff = trpc.joining.task.assignable.useQuery(undefined, {
    enabled: target?.kind === 'reassign',
  });
  const complete = trpc.joining.task.complete.useMutation();
  const notNeeded = trpc.joining.task.notNeeded.useMutation();
  const reassign = trpc.joining.task.reassign.useMutation();
  const refreshTasks = trpc.joining.task.refresh.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const done = (key: string) => () => {
    setTarget(null);
    toast({ title: tt(key), tone: 'positive' });
    void utils.joining.invalidate();
  };
  const open = view.tasks.filter((x) => x.status === 'open');
  return (
    <Card padding="md" data-testid="tasks-card">
      <CardHeader
        title={t('tasksTitle')}
        subtitle={t('tasksSubtitle', {
          done: view.tasks.filter((x) => x.status !== 'open' && x.status !== 'cancelled').length,
          total: view.tasks.filter((x) => x.status !== 'cancelled').length,
        })}
        action={
          manage ? (
            <Button
              loading={refreshTasks.isPending}
              onClick={() =>
                refreshTasks.mutate(
                  { joiningId: view.id },
                  {
                    onSuccess: (r) => {
                      toast({ title: tt('refreshed', { count: r.added }) });
                      void utils.joining.invalidate();
                    },
                    onError: fail,
                  },
                )
              }
            >
              {tt('refresh')}
            </Button>
          ) : undefined
        }
      />
      {view.tasks.length === 0 ? (
        <EmptyState illustration="inbox" title={tt('emptyTitle')} description={tt('emptyBody')} />
      ) : (
        <ul>
          {view.tasks.map((task) => (
            <li
              key={task.id}
              className="flex flex-col gap-2 border-b border-border py-3 last:border-b-0 sm:flex-row sm:items-center"
              data-testid="task-row"
              data-key={task.key}
              data-status={task.status}
            >
              <div className="min-w-0 flex-1">
                <p className="text-body font-medium">{task.title}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-2 text-callout text-text-2">
                  <span>
                    {to(task.ownerKind)}
                    {task.ownerRoleName ? ` (${task.ownerRoleName})` : ''}
                    {task.assigneeName ? `: ${task.assigneeName}` : ''}
                  </span>
                  <span>
                    <Dated text={tt('due', { date: DATE_TOKEN })} date={task.dueDate} />
                  </span>
                  {task.overdue && <Badge tone="negative">{tt('overdue')}</Badge>}
                  {task.blocksConversion && task.status === 'open' && (
                    <Badge tone="warning">{tt('blocks')}</Badge>
                  )}
                  {task.ownerKind === 'reporting_manager' &&
                    !task.assigneeName &&
                    task.status === 'open' && <Badge tone="warning">{tt('unassigned')}</Badge>}
                </p>
                {task.note && task.status !== 'open' && (
                  <p className="mt-0.5 text-callout text-text-2">{task.note}</p>
                )}
              </div>
              {task.status === 'open' ? (
                view.can.manage && view.status === 'preparing' ? (
                  <Menu>
                    <MenuTrigger asChild>
                      <Button size="sm" trailing={<ChevronDown aria-hidden="true" />}>
                        {tt('act')}
                      </Button>
                    </MenuTrigger>
                    <MenuContent align="end">
                      <MenuItem onSelect={() => setTarget({ task, kind: 'done' })}>
                        {tt('markDone')}
                      </MenuItem>
                      <MenuItem onSelect={() => setTarget({ task, kind: 'notNeeded' })}>
                        {tt('notNeeded')}
                      </MenuItem>
                      <MenuItem onSelect={() => setTarget({ task, kind: 'reassign' })}>
                        {tt('reassign')}
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                ) : null
              ) : (
                <Badge tone={task.status === 'done' ? 'positive' : 'neutral'}>
                  {tt(`status.${task.status}`)}
                </Badge>
              )}
            </li>
          ))}
        </ul>
      )}
      {open.length === 0 && view.tasks.length > 0 && (
        <p className="mt-3 text-callout text-positive-ink">{tt('allDone')}</p>
      )}
      <ReasonDialog
        open={target?.kind === 'done'}
        onOpenChange={(o) => !o && setTarget(null)}
        title={tt('doneTitle')}
        label={tt('noteLabel')}
        confirm={tt('markDone')}
        optional
        loading={complete.isPending}
        onConfirm={(note) =>
          target &&
          complete.mutate(
            { taskId: target.task.id, ...(note ? { note } : {}) },
            { onSuccess: done('doneToast'), onError: fail },
          )
        }
      />
      <ReasonDialog
        open={target?.kind === 'notNeeded'}
        onOpenChange={(o) => !o && setTarget(null)}
        title={tt('notNeededTitle')}
        description={tt('notNeededBody')}
        label={tt('reasonLabel')}
        confirm={tt('notNeeded')}
        loading={notNeeded.isPending}
        onConfirm={(reason) =>
          target &&
          notNeeded.mutate(
            { taskId: target.task.id, reason },
            { onSuccess: done('notNeededToast'), onError: fail },
          )
        }
      />
      <Dialog open={target?.kind === 'reassign'} onOpenChange={(o) => !o && setTarget(null)}>
        <DialogContent
          title={tt('reassignTitle')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setTarget(null)}>{tt('cancel')}</Button>
              <Button
                variant="primary"
                disabled={!assignee}
                loading={reassign.isPending}
                onClick={() =>
                  target &&
                  reassign.mutate(
                    { taskId: target.task.id, userId: assignee },
                    { onSuccess: done('reassignToast'), onError: fail },
                  )
                }
              >
                {tt('reassign')}
              </Button>
            </>
          }
        >
          <Field label={tt('assignee')}>
            <Select
              aria-label={tt('assignee')}
              value={assignee}
              onValueChange={setAssignee}
              placeholder={tt('choosePerson')}
              options={(staff.data ?? []).map((u) => ({ value: u.id, label: u.name }))}
            />
          </Field>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ---------------------------------------------------------------------------------- policies

function PoliciesCard({ view }: { view: JoiningRecord }) {
  const t = useT('record');
  const tp = useT('policy');
  return (
    <Card padding="md" data-testid="policies-card">
      <CardHeader
        title={t('policiesTitle')}
        subtitle={tp('summary', {
          signed: view.policies.filter((p) => p.status === 'signed').length,
          total: view.policies.length,
        })}
      />
      {view.policies.length === 0 ? (
        <p className="text-callout text-text-2">{tp('none')}</p>
      ) : (
        <ul>
          {view.policies.map((p) => (
            <li
              key={p.id}
              className="flex items-center gap-3 border-b border-border py-3 last:border-b-0"
              data-status={p.status}
            >
              <div className="min-w-0 flex-1">
                <p className="text-body">{p.policyTitle}</p>
                <p className="text-callout text-text-2">
                  {tp(`timing.${p.timing}`)}
                  {p.dueDate ? (
                    <>
                      {' · '}
                      <Dated text={tp('due', { date: DATE_TOKEN })} date={p.dueDate} />
                    </>
                  ) : null}
                </p>
              </div>
              {p.status === 'signed' ? (
                <Badge tone="positive">{tp('signed')}</Badge>
              ) : p.overdue ? (
                <Badge tone="negative">{tp('overdue')}</Badge>
              ) : (
                <Badge tone="neutral">{p.opened ? tp('opened') : tp('notOpened')}</Badge>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------ joining day

function JoiningDayCard({
  view,
  manage,
  onOpen,
}: {
  view: JoiningRecord;
  manage: boolean;
  onOpen: (d: Dialogs) => void;
}) {
  const t = useT('record');
  const tr = useT('report');
  const tb = useT('blockers');
  const tc = useT('conversion');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const confirm = trpc.joining.report.confirm.useMutation();
  const withdraw = trpc.joining.conversion.withdraw.useMutation();
  const link = trpc.joining.report.link.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const { report, conversion } = view;
  const blockers = conversion.state.blockers;
  const texts = {
    makerCannotApprove: tc('makerCannotApprove'),
    rejectTitle: tc('rejectTitle'),
    rejectBody: tc('rejectBody'),
    sendBackTitle: tc('sendBackTitle'),
    sendBackBody: tc('sendBackBody'),
  };
  return (
    <Card padding="md" data-testid="joining-day-card">
      <CardHeader title={t('dayTitle')} subtitle={t('daySubtitle')} />
      <div className="flex flex-col gap-6">
        <section aria-labelledby="report-heading" className="flex flex-col gap-2">
          <h3 id="report-heading" className="text-headline">
            {tr('title')}
          </h3>
          {!report.recorded ? (
            <>
              <p className="text-callout text-text-2">{tr('notRecorded')}</p>
              {manage && (
                <Button
                  className="self-start"
                  onClick={() => onOpen('report')}
                  data-testid="record-report"
                >
                  {tr('record')}
                </Button>
              )}
            </>
          ) : (
            <>
              <p className="text-body" data-testid="report-summary">
                <Dated
                  text={tr('summary', {
                    date: DATE_TOKEN,
                    time: report.reportedTime ?? '',
                    place: report.place ?? '',
                  })}
                  date={report.reportedDate}
                />
                {report.managerName ? ` · ${tr('withManager', { name: report.managerName })}` : ''}
              </p>
              <p className="flex flex-wrap gap-2">
                <Badge tone={report.signed ? 'positive' : 'warning'}>
                  {report.signed ? tr('signed') : tr('notSigned')}
                </Badge>
                <Badge tone={report.confirmed ? 'positive' : 'neutral'}>
                  {report.confirmed
                    ? tr('confirmed', { name: report.confirmedByName ?? '' })
                    : tr('notConfirmed')}
                </Badge>
              </p>
              <div className="flex flex-wrap gap-2">
                {manage && report.signed && !report.confirmed && !report.recordedByViewer && (
                  <Button
                    variant="primary"
                    loading={confirm.isPending}
                    onClick={() =>
                      confirm.mutate(
                        { joiningId: view.id },
                        {
                          onSuccess: () => {
                            toast({ title: tr('confirmedToast'), tone: 'positive' });
                            void utils.joining.invalidate();
                          },
                          onError: fail,
                        },
                      )
                    }
                    data-testid="confirm-report"
                  >
                    {tr('confirm')}
                  </Button>
                )}
                {manage && report.signed && !report.confirmed && report.recordedByViewer && (
                  <p className="text-callout text-text-2">{tr('someoneElseConfirms')}</p>
                )}
                {manage && !report.signed && (
                  <Button onClick={() => onOpen('report')}>{tr('recordAgain')}</Button>
                )}
                <Button
                  loading={link.isPending}
                  leading={<ExternalLink aria-hidden="true" />}
                  onClick={() =>
                    link.mutate(
                      { joiningId: view.id },
                      { onSuccess: (r) => window.open(r.url, '_blank', 'noopener'), onError: fail },
                    )
                  }
                >
                  {tr('open')}
                </Button>
              </div>
            </>
          )}
        </section>

        <section
          aria-labelledby="conversion-heading"
          className="flex flex-col gap-3"
          data-testid="conversion"
        >
          <h3 id="conversion-heading" className="text-headline">
            {tc('title')}
          </h3>
          {conversion.converted ? (
            <ConvertedPanel view={view} converted={conversion.converted} />
          ) : view.status === 'did_not_join' ? (
            <p className="text-callout text-text-2">{tc('didNotJoin')}</p>
          ) : (
            <>
              {conversion.pending ? (
                <div className="flex flex-col gap-3" data-testid="conversion-pending">
                  <p className="text-body">
                    {tc('pending', { name: conversion.pending.preparedByName ?? '' })}
                  </p>
                  <p className="text-callout text-text-2" data-testid="pending-contribution">
                    {conversion.pending.contribution?.mode === 'propose'
                      ? tc('contributionProposed', {
                          pf: yesNo(tc, conversion.pending.contribution.pfMember),
                          ceiling: yesNo(tc, conversion.pending.contribution.pfRestrictToCeiling),
                          eps: yesNo(tc, conversion.pending.contribution.pfEpsMember),
                          state: conversion.prefill.stateCode ?? '',
                        })
                      : tc('contributionLater')}
                  </p>
                  {conversion.pending.approvalRequestId && (
                    <>
                      <ApprovalCard
                        requestId={conversion.pending.approvalRequestId}
                        texts={texts}
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <ApprovalDecisionBar
                          requestId={conversion.pending.approvalRequestId}
                          onDecided={() => void utils.joining.invalidate()}
                          texts={texts}
                        />
                        {conversion.pending.preparedByViewer && (
                          <Button
                            loading={withdraw.isPending}
                            onClick={() =>
                              withdraw.mutate(
                                { joiningId: view.id },
                                {
                                  onSuccess: () => {
                                    toast({ title: tc('withdrawnToast') });
                                    void utils.joining.invalidate();
                                  },
                                  onError: fail,
                                },
                              )
                            }
                          >
                            {tc('withdraw')}
                          </Button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              ) : blockers.length > 0 ? (
                <div data-testid="blockers">
                  <p className="mb-2 flex items-center gap-2 text-callout text-text-2">
                    <CircleAlert className="size-4" aria-hidden="true" />
                    {tc('standsInTheWay')}
                  </p>
                  <ul className="flex flex-col gap-1.5">
                    {blockers.map((b) => (
                      <li key={b.code} className="text-body" data-code={b.code}>
                        {tb(b.code, { count: b.count ?? 0 })}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <Banner tone="positive" title={tc('readyTitle')}>
                  <Dated
                    text={tc('readyBody', { date: DATE_TOKEN })}
                    date={conversion.state.actualJoiningDate}
                  />
                </Banner>
              )}
              {conversion.state.toFollow.length > 0 && (
                <p className="text-callout text-text-2" data-testid="to-follow">
                  {tc('toFollow', {
                    items: conversion.state.toFollow
                      .map((f) => `${f.label}${f.dueDate ? ` (${formatDate(f.dueDate)})` : ''}`)
                      .join('; '),
                  })}
                </p>
              )}
              {!conversion.pending && manage && (
                <Button
                  className="self-start"
                  variant="primary"
                  disabled={!conversion.ready}
                  leading={<Check aria-hidden="true" />}
                  onClick={() => onOpen('convert')}
                  data-testid="prepare-conversion"
                >
                  {tc('prepare')}
                </Button>
              )}
            </>
          )}
        </section>
      </div>
    </Card>
  );
}

const yesNo = (tc: ReturnType<typeof useT>, value: boolean) => tc(value ? 'yes' : 'no');

/** After the conversion: who the person is now, how they get in, and what still waits for approval. */
function ConvertedPanel({
  view,
  converted,
}: {
  view: JoiningRecord;
  converted: NonNullable<JoiningRecord['conversion']['converted']>;
}) {
  const tc = useT('conversion');
  const payHref = `/staff/people/${converted.personId}?tab=pay`;
  const waiting = converted.pay === 'waiting' || converted.contribution === 'waiting';
  return (
    <div className="flex flex-col gap-3" data-testid="converted">
      <Banner tone="positive" title={tc('doneTitle')}>
        {tc('doneBody', { name: view.name })}
      </Banner>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
        <dt className="text-callout text-text-2">{tc('employeeCode')}</dt>
        <dd data-testid="employee-code">
          {converted.employeeCode ? <Tag>{converted.employeeCode}</Tag> : '–'}
        </dd>
        <dt className="text-callout text-text-2">{tc('employeeRecord')}</dt>
        <dd>
          <Link
            href={`/staff/people/${converted.personId}`}
            className="inline-flex items-center gap-1 text-callout text-accent-ink"
            data-testid="open-employee"
          >
            {tc('openEmployee')} <ExternalLink className="size-3.5" aria-hidden="true" />
          </Link>
        </dd>
        {converted.probationEnd && (
          <>
            <dt className="text-callout text-text-2">{tc('probationEnds')}</dt>
            <dd data-testid="probation-end">
              <Dated text={DATE_TOKEN} date={converted.probationEnd} />
            </dd>
          </>
        )}
      </dl>
      <p className="text-body" data-testid="how-they-get-in">
        {tc('howTheyGetIn', { email: converted.workEmail ?? '' })}
      </p>
      <ul className="flex flex-col gap-1.5" data-testid="still-waiting">
        <li className="text-body">{tc(`pay.${converted.pay}`)}</li>
        <li className="text-body" data-testid="contribution-state">
          {tc(`contribution.${converted.contribution}`)}
        </li>
      </ul>
      {(waiting || converted.contribution === 'later') && (
        <Link
          href={payHref}
          className="inline-flex items-center gap-1 self-start text-callout text-accent-ink"
          data-testid="open-pay-tab"
        >
          {waiting ? tc('openToApprove') : tc('openToSet')}{' '}
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------- dialogs

function ArrangementsDialog({
  view,
  open,
  onClose,
}: {
  view: JoiningRecord;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT('arrangements');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [place, setPlace] = useState(view.arrangements.place);
  const [time, setTime] = useState(clock(view.arrangements.time) || '09:30');
  const [contact, setContact] = useState(view.arrangements.contactName ?? '');
  const save = trpc.joining.arrangements.useMutation({
    onSuccess: () => {
      onClose();
      toast({ title: t('saved'), tone: 'positive' });
      void utils.joining.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('body')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={place.trim().length < 2 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)}
              onClick={() =>
                save.mutate({
                  joiningId: view.id,
                  place: place.trim(),
                  time,
                  ...(contact.trim() ? { contactName: contact.trim() } : {}),
                })
              }
              data-testid="save-arrangements"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('place')}>
            <Input
              value={place}
              onChange={(e) => setPlace(e.target.value)}
              data-testid="arr-place"
            />
          </Field>
          <Field label={t('time')}>
            <Input
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              data-testid="arr-time"
            />
          </Field>
          <Field label={t('contact')} optionalLabel={t('optional')}>
            <Input
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              data-testid="arr-contact"
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BuddyDialog({
  view,
  open,
  onClose,
}: {
  view: JoiningRecord;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT('buddy');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [personId, setPersonId] = useState('');
  const options = trpc.joining.buddyOptions.useQuery({ joiningId: view.id }, { enabled: open });
  const assign = trpc.joining.assignBuddy.useMutation({
    onSuccess: () => {
      onClose();
      toast({ title: t('saved'), tone: 'positive' });
      void utils.joining.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('body')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!personId}
              loading={assign.isPending}
              onClick={() => assign.mutate({ joiningId: view.id, personId })}
              data-testid="save-buddy"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <Field label={t('who')}>
          <Select
            aria-label={t('who')}
            value={personId}
            onValueChange={setPersonId}
            placeholder={t('choose')}
            options={(options.data ?? []).map((p) => ({
              value: p.personId,
              label: p.positionTitle ? `${p.name}, ${p.positionTitle}` : p.name,
            }))}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

function ReportDialog({
  view,
  open,
  onClose,
}: {
  view: JoiningRecord;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT('report');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [date, setDate] = useState<string | null>(view.today);
  const [time, setTime] = useState('09:30');
  const [place, setPlace] = useState(view.arrangements.place);
  const record = trpc.joining.report.record.useMutation({
    onSuccess: () => {
      onClose();
      toast({ title: t('recordedToast'), tone: 'positive' });
      void utils.joining.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('dialogTitle')}
        description={t('dialogBody')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || place.trim().length < 2}
              loading={record.isPending}
              onClick={() =>
                date &&
                record.mutate({
                  joiningId: view.id,
                  reportedDate: date,
                  reportedTime: time,
                  place: place.trim(),
                })
              }
              data-testid="save-report"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('date')}>
            <DatePicker
              value={date}
              onValueChange={setDate}
              max={view.today}
              today={view.today}
              aria-label={t('date')}
            />
          </Field>
          <Field label={t('time')}>
            <Input
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              data-testid="report-time"
            />
          </Field>
          <Field label={t('place')}>
            <Input
              value={place}
              onChange={(e) => setPlace(e.target.value)}
              data-testid="report-place"
            />
          </Field>
          {view.manager && (
            <p className="text-callout text-text-2">
              {t('managerKnown', { name: view.manager.name })}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ConvertDialog({
  view,
  open,
  onClose,
}: {
  view: JoiningRecord;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT('conversion');
  const errorText = useJoiningError();
  const utils = trpc.useUtils();
  const [email, setEmail] = useState('');
  const [type, setType] = useState<'permanent' | 'fixed_term'>('permanent');
  const [end, setEnd] = useState<string | null>(null);
  // Nothing is chosen for the preparer: every answer starts empty.
  const [mode, setMode] = useState<'' | 'propose' | 'later'>('');
  const [pf, setPf] = useState<'' | 'yes' | 'no'>('');
  const [ceiling, setCeiling] = useState<'' | 'yes' | 'no'>('');
  const [eps, setEps] = useState<'' | 'yes' | 'no'>('');
  const prefill = view.conversion.prefill;
  const prepare = trpc.joining.conversion.prepare.useMutation({
    onSuccess: () => {
      onClose();
      toast({ title: t('preparedToast'), tone: 'positive' });
      void utils.joining.invalidate();
      void utils.approvals.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const chosen =
    mode === 'later' || (mode === 'propose' && pf !== '' && ceiling !== '' && eps !== '');
  const valid =
    /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) &&
    (type === 'permanent' || Boolean(end)) &&
    chosen;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('dialogTitle')}
        description={t('dialogBody', { date: formatDate(view.conversion.state.actualJoiningDate) })}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!valid}
              loading={prepare.isPending}
              onClick={() =>
                prepare.mutate({
                  joiningId: view.id,
                  workEmail: email.trim(),
                  employmentType: type,
                  ...(type === 'fixed_term' && end ? { contractEndDate: end } : {}),
                  contribution:
                    mode === 'propose'
                      ? {
                          mode: 'propose',
                          pfMember: pf === 'yes',
                          pfRestrictToCeiling: ceiling === 'yes',
                          pfEpsMember: eps === 'yes',
                        }
                      : { mode: 'later' },
                })
              }
              data-testid="send-conversion"
            >
              {t('sendForApproval')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <p className="text-callout text-text-2">
            {t('knownFromOffer', { months: view.conversion.probationMonths ?? 0 })}
          </p>
          <Field label={t('workEmail')} hint={t('workEmailHint')}>
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="off"
              data-testid="work-email"
            />
          </Field>
          <Field label={t('employmentType')}>
            <Select
              aria-label={t('employmentType')}
              value={type}
              onValueChange={(v) => setType(v as 'permanent' | 'fixed_term')}
              options={[
                { value: 'permanent', label: t('regular') },
                { value: 'fixed_term', label: t('fixedTerm') },
              ]}
            />
          </Field>
          {type === 'fixed_term' && (
            <Field label={t('contractEnd')}>
              <DatePicker
                value={end}
                onValueChange={setEnd}
                min={view.today}
                today={view.today}
                aria-label={t('contractEnd')}
              />
            </Field>
          )}
          <fieldset className="flex flex-col gap-3" data-testid="contribution-choice">
            <legend className="text-body font-medium">{t('contributionTitle')}</legend>
            <p className="text-callout text-text-2" data-testid="contribution-known">
              {t('contributionKnown', {
                state: prefill.stateCode ?? t('notGiven'),
                gender: prefill.gender ? t(`gender.${prefill.gender}`) : t('notGiven'),
                earlier:
                  prefill.earlierPfMember === null
                    ? t('notGiven')
                    : t(prefill.earlierPfMember ? 'yes' : 'no'),
                international:
                  prefill.internationalWorker === null
                    ? t('notGiven')
                    : prefill.internationalWorker
                      ? [t('yes'), prefill.country].filter(Boolean).join(', ')
                      : t('no'),
              })}
            </p>
            <RadioGroup
              aria-label={t('contributionTitle')}
              value={mode}
              onValueChange={(v) => setMode(v as typeof mode)}
              options={[
                {
                  value: 'propose',
                  label: t('contributionNow'),
                  description: prefill.stateCode ? undefined : t('contributionNoState'),
                  disabled: !prefill.stateCode,
                },
                { value: 'later', label: t('contributionLaterOption') },
              ]}
            />
            {mode === 'propose' && (
              <div className="flex flex-col gap-3" data-testid="contribution-questions">
                <Field label={t('pfMember')}>
                  <YesNo
                    label={t('pfMember')}
                    value={pf}
                    onChange={(v) => {
                      setPf(v);
                      if (v === 'no' && eps === 'yes') setEps('');
                    }}
                    t={t}
                    testId="pf"
                  />
                </Field>
                <Field label={t('restrictToCeiling')}>
                  <YesNo
                    label={t('restrictToCeiling')}
                    value={ceiling}
                    onChange={setCeiling}
                    t={t}
                    testId="ceiling"
                  />
                </Field>
                <Field label={t('epsMember')}>
                  <YesNo
                    label={t('epsMember')}
                    value={eps}
                    onChange={setEps}
                    t={t}
                    testId="eps"
                    disabledYes={pf === 'no'}
                  />
                </Field>
                <p className="text-callout text-text-2">{t('contributionApproved')}</p>
              </div>
            )}
          </fieldset>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function YesNo({
  label,
  value,
  onChange,
  t,
  testId,
  disabledYes = false,
}: {
  label: string;
  value: '' | 'yes' | 'no';
  onChange: (value: '' | 'yes' | 'no') => void;
  t: ReturnType<typeof useT>;
  testId: string;
  disabledYes?: boolean;
}) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(v) => onChange(v as 'yes' | 'no')}
      data-testid={testId}
      className="flex-row gap-6"
      options={[
        { value: 'yes', label: t('yes'), disabled: disabledYes },
        { value: 'no', label: t('no') },
      ]}
    />
  );
}

export { statusTone, JOINING_PATHS, useCan };
