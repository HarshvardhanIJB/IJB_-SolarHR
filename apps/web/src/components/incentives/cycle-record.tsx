'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DataTable,
  DescriptionList,
  EmptyState,
  Field,
  PageSkeleton,
  RecordPage,
  Sheet,
  SheetContent,
  Stepper,
  TabPanel,
  Textarea,
  createDataTableColumns,
  toast,
  type DataTableColumn,
} from '@solarhr/ui';
import { Calculator, Check, SendHorizontal, Undo2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import {
  CYCLE_TONE,
  dayText,
  periodText,
  useIncentiveAccess,
  useIncentiveError,
  useMoney,
  useStepText,
  type CycleDetail,
} from './hooks';

type PersonRow = CycleDetail['people'][number];
const col = createDataTableColumns<PersonRow>();
const pad = (paise: string) => paise.replace('-', '').padStart(15, '0');
const STAGE_INDEX: Record<string, number> = {
  draft: 0,
  computed: 1,
  verified: 2,
  approved: 3,
  paid: 4,
  cancelled: 0,
};

/** One cycle: its four stages, the people it pays with the working behind each amount, the rule and the history. */
export function CycleRecord({ cycleId }: { cycleId: string }) {
  const t = useTranslations('incentives.cycle');
  const status = useTranslations('incentives.cycleStatus');
  const access = useIncentiveAccess();
  const money = useMoney();
  const errorText = useIncentiveError();
  const stepText = useStepText();
  const utils = trpc.useUtils();
  const cycle = trpc.incentives.cycles.get.useQuery({ cycleId }, { retry: false });
  const [open, setOpen] = useState<PersonRow | null>(null);
  const [back, setBack] = useState(false);
  // A reason asked for before one of the audited steps: closing, cancelling, taking a line off payroll.
  const [reasonFor, setReasonFor] = useState<{
    kind: 'close' | 'cancel' | 'release';
    lineId?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = (title: string) => ({
    onSuccess: () => {
      toast({ title, tone: 'positive' as const });
      setError(null);
      void utils.incentives.invalidate();
      void utils.approvals.invalidate();
    },
    onError: (e: unknown) => setError(errorText(e)),
  });
  const compute = trpc.incentives.cycles.compute.useMutation(done(t('computed')));
  const send = trpc.incentives.cycles.send.useMutation(done(t('sent')));
  const verify = trpc.incentives.cycles.verify.useMutation(done(t('verified')));
  const approve = trpc.incentives.cycles.approve.useMutation(done(t('approved')));
  const approveRelease = trpc.incentives.cycles.approveRelease.useMutation(done(t('released')));

  if (cycle.isLoadingError)
    return (
      <div className="p-6">
        <LoadError query={cycle} />
      </div>
    );
  if (!cycle.data) return <PageSkeleton kind="record" label={t('loading')} />;
  const c = cycle.data;
  const busy = compute.isPending || send.isPending || verify.isPending || approve.isPending;
  const columns = [
    col.accessor('name', {
      id: 'name',
      header: t('person'),
      meta: { label: t('person'), primary: true },
      cell: (info) => (
        <span
          className="flex flex-col"
          data-testid="cycle-person"
          data-id={info.row.original.personId}
        >
          <span className="text-callout">{info.getValue()}</span>
          {info.row.original.employeeCode && (
            <span className="text-caption text-text-2">{info.row.original.employeeCode}</span>
          )}
        </span>
      ),
    }),
    col.accessor((r) => pad(r.earningPaise), {
      id: 'earning',
      header: t('earning'),
      meta: { label: t('earning'), align: 'right' },
      cell: (info) => <span className="num">{money(info.row.original.earningPaise)}</span>,
    }),
    col.accessor((r) => pad(r.adjustmentPaise), {
      id: 'adjustment',
      header: t('adjustment'),
      meta: { label: t('adjustment'), align: 'right' },
      cell: (info) => <span className="num">{money(info.row.original.adjustmentPaise)}</span>,
    }),
    col.accessor((r) => pad(r.clawbackPaise), {
      id: 'clawback',
      header: t('clawback'),
      meta: { label: t('clawback'), align: 'right' },
      cell: (info) => <span className="num">{money(info.row.original.clawbackPaise)}</span>,
    }),
    col.accessor((r) => pad(r.netPaise), {
      id: 'net',
      header: t('net'),
      meta: { label: t('net'), align: 'right' },
      cell: (info) => (
        <span className="num" data-testid="person-net">
          {money(info.row.original.netPaise)}
        </span>
      ),
    }),
  ] as DataTableColumn<PersonRow>[];

  const waiting = c.awaiting === 'verification';
  const canCompute =
    access.prepare && !waiting && (c.status === 'draft' || c.status === 'computed');
  const actions = (
    <>
      {access.approve && c.zero && (
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => setReasonFor({ kind: 'close' })}
          data-testid="close-cycle"
        >
          {t('closeZero')}
        </Button>
      )}
      {access.prepare && (c.status === 'draft' || c.status === 'computed') && !waiting && (
        <Button
          disabled={busy}
          onClick={() => setReasonFor({ kind: 'cancel' })}
          data-testid="cancel-cycle"
        >
          {t('cancel')}
        </Button>
      )}
      {canCompute && (
        <Button
          leading={<Calculator />}
          loading={compute.isPending}
          disabled={busy}
          onClick={() => compute.mutate({ cycleId })}
          data-testid="compute-cycle"
        >
          {c.status === 'draft' ? t('compute') : t('computeAgain')}
        </Button>
      )}
      {access.prepare && c.status === 'computed' && !c.stale && !waiting && (
        <Button
          variant="primary"
          leading={<SendHorizontal />}
          loading={send.isPending}
          disabled={busy}
          onClick={() => send.mutate({ cycleId })}
          data-testid="send-cycle"
        >
          {t('send')}
        </Button>
      )}
      {access.verify && c.status === 'computed' && !c.stale && waiting && (
        <Button
          variant="primary"
          leading={<Check />}
          loading={verify.isPending}
          disabled={busy}
          onClick={() => verify.mutate({ cycleId })}
          data-testid="verify-cycle"
        >
          {t('verify')}
        </Button>
      )}
      {access.approve && c.status === 'verified' && (
        <Button
          variant="primary"
          leading={<Check />}
          loading={approve.isPending}
          disabled={busy}
          onClick={() => approve.mutate({ cycleId })}
          data-testid="approve-cycle"
        >
          {t('approve')}
        </Button>
      )}
      {((access.verify && c.status === 'computed') ||
        (access.approve && (c.status === 'verified' || c.status === 'approved'))) && (
        <Button leading={<Undo2 />} onClick={() => setBack(true)} data-testid="send-back">
          {t('sendBack')}
        </Button>
      )}
    </>
  );
  const details = [
    { label: t('scheme'), value: c.schemeName },
    { label: t('period'), value: periodText(c.periodFrom, c.periodTo) },
    {
      label: t('route'),
      value: c.route === 'off_cycle' ? t('routeOffCycle') : t('routeRegular'),
    },
    {
      label: t('total'),
      value: (
        <span className="num" data-testid="cycle-total">
          {money(c.totalPaise)}
        </span>
      ),
    },
    ...(c.paidOn ? [{ label: t('paidOn'), value: dayText(c.paidOn) }] : []),
  ];
  return (
    <>
      <RecordPage
        notice={cycle.isError ? <LoadError query={cycle} /> : undefined}
        header={{
          title: c.serial,
          subtitle: c.schemeName,
          back: { href: '/staff/incentives', label: t('back') },
          meta: (
            <Badge tone={CYCLE_TONE[c.status] ?? 'neutral'} icon={false}>
              <span data-testid="cycle-status" data-status={c.status}>
                {status(c.status as never)}
              </span>
            </Badge>
          ),
          actions,
        }}
        tabs={[
          { value: 'people', label: t('tabPeople'), count: c.people.length },
          { value: 'rule', label: t('tabRule') },
          { value: 'history', label: t('tabHistory'), count: c.events.length },
        ]}
        aside={
          <Card padding="md">
            <h2 className="mb-3 text-headline">{t('details')}</h2>
            <DescriptionList items={details} columns={1} />
          </Card>
        }
      >
        <TabPanel value="people">
          <div className="flex flex-col gap-4">
            <Stepper
              label={t('stages')}
              current={STAGE_INDEX[c.status] ?? 0}
              steps={[
                { id: 'compute', label: t('stageCompute') },
                { id: 'verify', label: t('stageVerify') },
                { id: 'approve', label: t('stageApprove') },
                { id: 'pay', label: t('stagePay') },
              ]}
            />
            {c.stale && (
              <Banner tone="warning" title={t('staleTitle')}>
                {t('staleText')}
              </Banner>
            )}
            {c.sentBackReason && c.status === 'draft' && (
              <Banner tone="info" title={t('sentBackTitle')}>
                {c.sentBackReason}
              </Banner>
            )}
            {c.awaiting && (
              <Banner
                tone="info"
                title={
                  c.awaiting === 'verification'
                    ? t('waitingVerificationTitle')
                    : t('waitingApprovalTitle')
                }
              >
                {c.awaiting === 'verification'
                  ? t('waitingVerificationText')
                  : t('waitingApprovalText')}
              </Banner>
            )}
            {c.zero && (
              <Banner tone="info" title={t('closeZeroTitle')}>
                {t('closeZeroText')}
              </Banner>
            )}
            {c.periodChanged && (
              <Banner tone="warning" title={t('periodChangedTitle')}>
                {t('periodChangedText')}
              </Banner>
            )}
            {c.stuck.length > 0 && (
              <Banner tone="warning" title={t('stuckTitle')}>
                {t('stuckText')}
              </Banner>
            )}
            {c.stuck.map((l) => (
              <div
                key={l.lineId}
                className="flex flex-wrap items-center justify-between gap-2"
                data-testid="stuck-line"
              >
                <span className="text-callout">
                  {l.name} · {money(l.amountPaise)}
                  {l.requested && l.reason ? ` · ${t('releaseAsked', { reason: l.reason })}` : ''}
                </span>
                {!l.requested && access.prepare && (
                  <Button
                    onClick={() => setReasonFor({ kind: 'release', lineId: l.lineId })}
                    data-testid="ask-release"
                  >
                    {t('askRelease')}
                  </Button>
                )}
                {l.requested && !l.requestedByMe && access.approve && (
                  <Button
                    variant="primary"
                    loading={approveRelease.isPending}
                    onClick={() => approveRelease.mutate({ lineId: l.lineId })}
                    data-testid="approve-release"
                  >
                    {t('approveRelease')}
                  </Button>
                )}
              </div>
            ))}
            {c.status === 'approved' && (
              <Banner tone="info" title={t('approvedTitle')}>
                {c.route === 'off_cycle' ? t('approvedOffCycle') : t('approvedRegular')}
              </Banner>
            )}
            {error && <Banner tone="negative" title={error} />}
            <DataTable<PersonRow>
              data={c.people}
              columns={columns}
              getRowId={(r) => r.personId}
              label={t('tabPeople')}
              selectable={false}
              onRowOpen={(r) => setOpen(r)}
              empty={
                <EmptyState
                  illustration="documents"
                  title={t('noPeopleTitle')}
                  description={t('noPeopleText')}
                />
              }
              renderMobileRow={(r) => (
                <div
                  className="flex items-start justify-between gap-3 py-1"
                  data-testid="cycle-person"
                  data-id={r.personId}
                >
                  <span className="min-w-0 text-callout">{r.name}</span>
                  <span className="num shrink-0 text-callout">{money(r.netPaise)}</span>
                </div>
              )}
            />
          </div>
        </TabPanel>
        <TabPanel value="rule">
          <Card padding="md">
            <p className="mb-2 text-callout text-text-2">{t('ruleIntro')}</p>
            <ul className="flex flex-col gap-1 text-callout" data-testid="cycle-rule">
              {c.rule.map((w, i) => (
                <li key={i}>{stepText(w)}</li>
              ))}
            </ul>
          </Card>
        </TabPanel>
        <TabPanel value="history">
          <ol className="flex flex-col gap-2" data-testid="cycle-events">
            {c.events.map((e) => (
              <li key={e.id} className="text-callout">
                <span className="text-text-2">{dayText(e.at.slice(0, 10))}</span> ·{' '}
                {t(`event.${e.action}` as never)}
                {e.by ? ` · ${e.by}` : ''}
                {e.note ? ` · ${e.note}` : ''}
              </li>
            ))}
          </ol>
        </TabPanel>
      </RecordPage>
      <WorkingSheet cycleId={cycleId} row={open} onClose={() => setOpen(null)} />
      <ReasonSheet
        step={reasonFor}
        cycleId={cycleId}
        onClose={() => setReasonFor(null)}
        onDone={() => {
          void utils.incentives.invalidate();
          void utils.approvals.invalidate();
        }}
      />
      <SendBackSheet
        open={back}
        cycleId={cycleId}
        onClose={() => setBack(false)}
        onDone={() => {
          void utils.incentives.invalidate();
          void utils.approvals.invalidate();
        }}
      />
    </>
  );
}

function WorkingSheet({
  cycleId,
  row,
  onClose,
}: {
  cycleId: string;
  row: PersonRow | null;
  onClose: () => void;
}) {
  const t = useTranslations('incentives.working');
  const tc = useTranslations('incentives.common');
  const kind = useTranslations('incentives.lineKind');
  const money = useMoney();
  const stepText = useStepText();
  const line = trpc.incentives.cycles.line.useQuery(
    { cycleId, personId: row?.personId ?? '00000000-0000-4000-8000-000000000000' },
    { enabled: row !== null, retry: false },
  );
  return (
    <Sheet open={row !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={row?.name ?? t('title')}
        description={t('body')}
        footer={<Button onClick={onClose}>{tc('close')}</Button>}
      >
        {line.isError && <LoadError query={line} />}
        {line.data && (
          <div className="flex flex-col gap-4" data-testid="working">
            {line.data.lines.map((l) => (
              <Card key={l.id} padding="md">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <h3 className="text-headline">{kind(l.kind as never)}</h3>
                  <span className="num text-headline">{money(l.amountPaise)}</span>
                </div>
                <ul className="flex flex-col gap-1 text-callout">
                  {l.steps.map((s, i) => (
                    <li key={i}>{stepText(s)}</li>
                  ))}
                </ul>
              </Card>
            ))}
            {line.data.inputs.length > 0 && (
              <div>
                <h3 className="mb-1 text-headline">{t('inputs')}</h3>
                <ul className="text-callout">
                  {line.data.inputs.map((i) => (
                    <li key={i.id}>
                      {i.ref || i.measureKey} · {dayText(i.occurredOn)} ·{' '}
                      <span className="num">{Number(i.valueMilli) / 1000}</span>
                      {i.late ? ` · ${t('late')}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function SendBackSheet({
  open,
  cycleId,
  onClose,
  onDone,
}: {
  open: boolean;
  cycleId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('incentives.sendBack');
  const tc = useTranslations('incentives.common');
  const errorText = useIncentiveError();
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const back = trpc.incentives.cycles.sendBack.useMutation({
    onSuccess: () => {
      toast({ title: t('done'), tone: 'positive' });
      setComment('');
      onDone();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={back.isPending}
              onClick={() => {
                setError(null);
                back.mutate({ cycleId, comment });
              }}
              data-testid="send-back-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t('reason')} required>
            <Textarea
              rows={3}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              aria-label={t('reason')}
              data-testid="send-back-reason"
            />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Asks why, then does one of the audited steps: close a cycle with nothing to pay, cancel one, take a line off payroll. */
function ReasonSheet({
  step,
  cycleId,
  onClose,
  onDone,
}: {
  step: { kind: 'close' | 'cancel' | 'release'; lineId?: string } | null;
  cycleId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('incentives.reason');
  const tc = useTranslations('incentives.common');
  const cycleText = useTranslations('incentives.cycle');
  const errorText = useIncentiveError();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const finish = (title: string) => ({
    onSuccess: () => {
      toast({ title, tone: 'positive' as const });
      setReason('');
      setError(null);
      onDone();
      onClose();
    },
    onError: (e: unknown) => setError(errorText(e)),
  });
  const close = trpc.incentives.cycles.close.useMutation(finish(cycleText('closed')));
  const cancel = trpc.incentives.cycles.cancel.useMutation(finish(cycleText('cancelled')));
  const release = trpc.incentives.cycles.requestRelease.useMutation(
    finish(cycleText('releaseAsk')),
  );
  const pending = close.isPending || cancel.isPending || release.isPending;
  const submit = () => {
    setError(null);
    if (step?.kind === 'close') close.mutate({ cycleId, reason });
    else if (step?.kind === 'cancel') cancel.mutate({ cycleId, reason });
    else if (step?.kind === 'release' && step.lineId)
      release.mutate({ lineId: step.lineId, reason });
  };
  return (
    <Sheet open={step !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={pending}
              onClick={submit}
              data-testid="reason-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label={t('label')} required>
            <Textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              aria-label={t('label')}
              data-testid="reason-text"
            />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
