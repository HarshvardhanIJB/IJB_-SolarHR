'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { CheckCircle2, Download, FileUp, Send, Undo2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { useRunTitle } from '../payroll-run/hooks';
import { useAsk } from '../payroll-run/use-ask';
import { useLostRefusal } from '../payroll-run/use-lost-refusal';
import {
  saveLink,
  useDayLabel,
  useErrorText,
  useMoney,
  useOutputsAccess,
  type BankFile,
  type PaymentRow,
} from './hooks';
import { RunOutputsNav, WhenOutputsReady } from './run-outputs-nav';

const FILE_TONE = { generated: 'warning', released: 'positive', void: 'neutral' } as const;
const PAY_TONE = {
  prepared: 'neutral',
  sent: 'accent',
  paid: 'positive',
  failed: 'negative',
  returned: 'negative',
  void: 'neutral',
} as const;

/** Bank files of a run and what happened to each payment: make a file, have it released, record paid, failed or returned. */
export function BankPage({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.bank');
  const title = useRunTitle();
  const run = trpc.payrollRun.runs.get.useQuery({ runId }, { retry: false });
  return (
    <Page>
      <PageHeader
        back={{ href: `/staff/payroll/runs/${runId}`, label: t('back') }}
        title={t('title')}
        subtitle={run.data ? title(run.data) : undefined}
      />
      <RunOutputsNav runId={runId} />
      <WhenOutputsReady runId={runId}>
        <Bank runId={runId} />
      </WhenOutputsReady>
    </Page>
  );
}

function Bank({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.bank');
  const errorText = useErrorText();
  const access = useOutputsAccess();
  const money = useMoney();
  const day = useDayLabel();
  const utils = trpc.useUtils();
  const files = trpc.payrollOutputs.bank.files.useQuery({ runId }, { retry: false });
  const state = trpc.payrollOutputs.payments.settlement.useQuery({ runId }, { retry: false });
  const payments = trpc.payrollOutputs.payments.list.useQuery({ runId }, { retry: false });
  const [making, setMaking] = useState<string[] | null>(null);
  const makeButton = useRef<HTMLButtonElement>(null);
  // The dialog is mounted on demand, so focus goes back to the button that opened it by hand.
  const closeMaking = () => {
    setMaking(null);
    setTimeout(() => makeButton.current?.focus(), 0);
  };
  const [importing, setImporting] = useState(false);
  const [recording, setRecording] = useState<PaymentRow | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const refresh = () => {
    void utils.payrollOutputs.bank.invalidate();
    void utils.payrollOutputs.payments.invalidate();
    void utils.payrollRun.runs.get.invalidate({ runId });
  };
  const lost = useLostRefusal(errorText);
  const markPaid = trpc.payrollOutputs.payments.recordRunPaid.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('runPaid'), tone: 'positive' });
      refresh();
    },
  });
  const paying = useAsk<true>();
  // The run's own total of what it pays, as the server worked it out; shown only to those who may see it.
  const run = trpc.payrollRun.runs.get.useQuery({ runId }, { retry: false });
  const paidTotal = run.data?.totals?.payNet;
  const s = state.data;
  const latest = (payments.data ?? []).filter((p) => p.latest);
  const reissuable = latest.filter((p) => p.status === 'failed' || p.status === 'returned');
  const released = (files.data ?? []).filter((f) => f.status === 'released');
  // One accent button on the page: recording the run, else the next file to release, else making one.
  const canRecordRun = !!s && s.run.status !== 'paid' && s.allPaid && access.pay;
  const nextRelease =
    !canRecordRun && access.release
      ? (files.data ?? []).find((f) => f.status === 'generated')?.id
      : undefined;
  return (
    <div className="flex flex-col gap-6">
      {state.isError && <LoadError query={state} title={errorText(state.error)} />}
      {s && (
        <Card padding="md" data-testid="settlement">
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
            <p className="basis-full text-caption text-text-2">{t('settlementCounts')}</p>
            <dl className="grid flex-1 grid-cols-2 gap-x-6 gap-y-2 text-callout sm:grid-cols-3 lg:grid-cols-6">
              {(['payable', 'paid', 'sent', 'failed', 'returned', 'notInAFile'] as const).map(
                (k) => (
                  <div key={k}>
                    <dt className="text-caption text-text-2">{t(`settlement.${k}`)}</dt>
                    <dd className="num text-headline" data-testid={`settle-${k}`}>
                      {s[k]}
                    </dd>
                  </div>
                ),
              )}
            </dl>
            {s.run.status === 'paid' ? (
              <span data-testid="run-recorded-paid">
                <Badge tone="positive">
                  {t('recordedPaid', { date: s.run.paidOn ? day(s.run.paidOn) : '' })}
                </Badge>
              </span>
            ) : s.allPaid && access.pay ? (
              <Button
                variant="primary"
                leading={<CheckCircle2 />}
                disabled={!s.run.canRecord || run.isLoading || !files.data}
                loading={markPaid.isPending}
                onClick={() => paying.ask(true)}
                data-testid="record-run-paid"
              >
                {t('recordPaid')}
              </Button>
            ) : null}
          </div>
          {s.allPaid && s.run.status !== 'paid' && !s.run.canRecord && (
            <p className="mt-3 text-callout text-text-2">{t('recordPaidWho')}</p>
          )}
          {markPaid.isError && (
            <Banner tone="negative" title={errorText(markPaid.error)} className="mt-3" />
          )}
          <ConfirmDialog
            open={paying.asked !== null}
            onOpenChange={paying.onOpenChange}
            title={t('paidConfirm.title')}
            description={[
              t('paidConfirm.text', {
                people: s.paid,
                files: new Set(released.map((f) => f.batchNo)).size,
              }),
              ...(paidTotal ? [t('paidConfirm.amount', { amount: money(paidTotal) })] : []),
              t('paidConfirm.final'),
            ].join(' ')}
            confirmLabel={t('recordPaid')}
            cancelLabel={t('paidConfirm.notYet')}
            onConfirm={() => markPaid.mutate({ runId })}
          />
        </Card>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="bank-files-h">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="bank-files-h" className="text-title-3">
            {t('files')}
          </h2>
          <div className="flex gap-2">
            {access.generate && (
              <Button
                ref={makeButton}
                variant={canRecordRun || nextRelease ? 'secondary' : 'primary'}
                leading={<Send />}
                onClick={() => setMaking([])}
                data-testid="make-file"
              >
                {t('make')}
              </Button>
            )}
          </div>
        </div>
        {files.isLoading && <Skeleton className="h-32" rounded="card" />}
        {files.isError && <LoadError query={files} title={errorText(files.error)} />}
        {files.data && files.data.length === 0 && (
          <EmptyState
            illustration="documents"
            title={t('noFiles')}
            description={t('noFilesText')}
            compact
          />
        )}
        <ul className="flex flex-col gap-3" data-testid="bank-files">
          {(files.data ?? []).map((f) => (
            <FileCard key={f.id} file={f} primary={f.id === nextRelease} onChanged={refresh} />
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="payments-h">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="payments-h" className="text-title-3">
            {t('payments')}
          </h2>
          <div className="flex flex-wrap gap-2">
            {access.generate && reissuable.length > 0 && (
              <Button
                leading={<Undo2 />}
                disabled={picked.length === 0}
                onClick={() => setMaking(picked)}
                data-testid="reissue"
              >
                {t('reissue', { count: picked.length })}
              </Button>
            )}
            {access.record && (
              <Button
                leading={<FileUp />}
                onClick={() => setImporting(true)}
                data-testid="import-response"
              >
                {t('import')}
              </Button>
            )}
          </div>
        </div>
        {payments.isLoading && <Skeleton className="h-48" rounded="card" />}
        {payments.isError && <LoadError query={payments} title={errorText(payments.error)} />}
        {payments.data && payments.data.length === 0 && (
          <p className="text-callout text-text-2">{t('noPayments')}</p>
        )}
        {payments.data && payments.data.length > 0 && (
          <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-card">
            <table
              className="w-full min-w-[44rem] border-collapse text-callout"
              aria-label={t('paymentsLabel')}
              data-testid="payments-table"
            >
              <thead>
                <tr className="bg-surface-2 text-left text-caption text-text-2">
                  <th scope="col" className="w-10 px-3 py-2">
                    <span className="sr-only">{t('pick')}</span>
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('person')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('reference')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    {t('amount')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('status')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    {t('reason')}
                  </th>
                  <th scope="col" className="px-3 py-2">
                    <span className="sr-only">{t('actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {payments.data.map((p) => (
                  <PaymentLine
                    key={p.id}
                    p={p}
                    money={money}
                    canRecord={access.record && p.fileStatus === 'released'}
                    pickable={
                      access.generate &&
                      p.latest &&
                      (p.status === 'failed' || p.status === 'returned')
                    }
                    picked={picked.includes(p.personId)}
                    onPick={(on) =>
                      setPicked((cur) =>
                        on ? [...cur, p.personId] : cur.filter((x) => x !== p.personId),
                      )
                    }
                    onRecord={() => setRecording(p)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {making && (
        <MakeFileDialog
          runId={runId}
          personIds={making}
          onClose={closeMaking}
          onMade={() => {
            setMaking(null);
            setPicked([]);
            refresh();
          }}
        />
      )}
      {importing && (
        <ImportDialog runId={runId} onClose={() => setImporting(false)} onDone={refresh} />
      )}
      {recording && (
        <RecordDialog payment={recording} onClose={() => setRecording(null)} onDone={refresh} />
      )}
    </div>
  );
}

function PaymentLine({
  p,
  money,
  canRecord,
  pickable,
  picked,
  onPick,
  onRecord,
}: {
  p: PaymentRow;
  money: (v: string | null) => string;
  canRecord: boolean;
  pickable: boolean;
  picked: boolean;
  onPick: (on: boolean) => void;
  onRecord: () => void;
}) {
  const t = useTranslations('payrollOutputs.bank');
  const day = useDayLabel();
  return (
    <tr
      className="border-t border-border"
      data-testid="payment-row"
      data-status={p.status}
      data-latest={p.latest}
    >
      <td className="px-3 py-3">
        {pickable && (
          <Checkbox
            checked={picked}
            onCheckedChange={(v) => onPick(v === true)}
            aria-label={t('pickFor', { name: p.personName })}
          />
        )}
      </td>
      <td className="px-3 py-3">
        <span className="font-medium">{p.personName}</span>
        {p.attempt > 1 && (
          <span className="ml-2 text-caption text-text-2">{t('attempt', { n: p.attempt })}</span>
        )}
      </td>
      <td className="num px-3 py-3 text-text-2">{p.reference}</td>
      <td className="num px-3 py-3 text-right">{money(p.amount)}</td>
      <td className="px-3 py-3">
        <Badge tone={PAY_TONE[p.status as keyof typeof PAY_TONE]}>
          {t(`payStatus.${p.status as 'paid'}`)}
        </Badge>
        {p.statusDate && <span className="ml-2 text-caption text-text-2">{day(p.statusDate)}</span>}
      </td>
      <td className="px-3 py-3 text-text-2">{p.reason ?? ''}</td>
      <td className="px-3 py-3 text-right">
        {canRecord && p.latest && p.status !== 'void' && (
          <Button size="sm" onClick={onRecord} aria-label={t('recordFor', { name: p.personName })}>
            {t('record')}
          </Button>
        )}
      </td>
    </tr>
  );
}

function FileCard({
  file,
  primary,
  onChanged,
}: {
  file: BankFile;
  primary: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations('payrollOutputs.bank');
  const errorText = useErrorText();
  const access = useOutputsAccess();
  const money = useMoney();
  const day = useDayLabel();
  const [rejecting, setRejecting] = useState(false);
  const lost = useLostRefusal(errorText);
  const release = trpc.payrollOutputs.bank.release.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('released'), tone: 'positive' });
      onChanged();
    },
  });
  const releasing = useAsk<true>();
  const download = trpc.payrollOutputs.bank.download.useMutation({
    onSuccess: (link) => {
      saveLink(link.url, link.fileName);
      onChanged();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const mine = access.userId !== null && file.madeBy !== null && false;
  void mine;
  return (
    <Card
      as="li"
      padding="md"
      data-testid="bank-file"
      data-status={file.status}
      data-kind={file.kind}
    >
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-headline">
            {t('fileTitle', { batch: file.batchNo })}
            {file.part > 1 ? ` · ${file.part}` : ''}
          </p>
          <p className="text-callout text-text-2">
            {file.layoutName} · {t('valueDate', { date: day(file.valueDate) })}
            {file.debit ? ` · ${file.debit.masked}` : ''}
          </p>
          <p className="mt-1 text-callout text-text-2">
            {t('madeBy', { name: file.madeBy ?? '' })}
            {file.releasedBy ? ` · ${t('releasedBy', { name: file.releasedBy })}` : ''}
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-x-6 text-callout">
          <div>
            <dt className="text-caption text-text-2">{t('people')}</dt>
            <dd className="num text-headline" data-testid="file-count">
              {file.people}
            </dd>
          </div>
          <div>
            <dt className="text-caption text-text-2">{t('total')}</dt>
            <dd className="num text-headline" data-testid="file-total">
              {money(file.total)}
            </dd>
          </div>
          <div>
            <dt className="text-caption text-text-2">{t('controlHash')}</dt>
            <dd className="num text-callout" data-testid="file-hash">
              {file.controlHash}
            </dd>
          </div>
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={FILE_TONE[file.status]}>{t(`fileStatus.${file.status}`)}</Badge>
          {file.kind === 'reissue' && (
            <Badge tone="neutral" icon={false}>
              {t('reissueBadge')}
            </Badge>
          )}
          {file.status === 'generated' && access.release && (
            <>
              <Button
                variant={primary ? 'primary' : 'secondary'}
                size="sm"
                loading={release.isPending}
                onClick={() => releasing.ask(true)}
                data-testid="release-file"
              >
                {t('release')}
              </Button>
              <Button size="sm" onClick={() => setRejecting(true)}>
                {t('reject')}
              </Button>
            </>
          )}
          {file.status === 'released' && access.download && (
            <Button
              size="sm"
              leading={<Download />}
              loading={download.isPending}
              onClick={() => download.mutate({ fileId: file.id })}
              data-testid="download-file"
            >
              {t('download')}
            </Button>
          )}
        </div>
      </div>
      {file.status === 'generated' && (
        <p className="mt-3 text-callout text-text-2">{t('waitingRelease')}</p>
      )}
      {release.isError && file.status === 'generated' && (
        <Banner tone="negative" title={errorText(release.error)} className="mt-3" />
      )}
      <ConfirmDialog
        open={releasing.asked !== null}
        onOpenChange={releasing.onOpenChange}
        title={t('releaseConfirm.title', { batch: file.batchNo })}
        description={t('releaseConfirm.text', {
          amount: money(file.total),
          people: file.people,
          date: day(file.valueDate),
          hash: file.controlHash,
        })}
        confirmLabel={t('release')}
        cancelLabel={t('releaseConfirm.notYet')}
        onConfirm={() => release.mutate({ fileId: file.id })}
      />
      {rejecting && (
        <RejectDialog fileId={file.id} onClose={() => setRejecting(false)} onDone={onChanged} />
      )}
    </Card>
  );
}

function RejectDialog({
  fileId,
  onClose,
  onDone,
}: {
  fileId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('payrollOutputs.bank.rejectDialog');
  const errorText = useErrorText();
  const [comment, setComment] = useState('');
  const lost = useLostRefusal(errorText);
  const reject = trpc.payrollOutputs.bank.reject.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      onDone();
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('text')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={comment.trim().length < 3}
              loading={reject.isPending}
              onClick={() => reject.mutate({ fileId, comment: comment.trim() })}
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {reject.isError && <Banner tone="negative" title={errorText(reject.error)} />}
          <Field label={t('comment')}>
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={300}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MakeFileDialog({
  runId,
  personIds,
  onClose,
  onMade,
}: {
  runId: string;
  personIds: string[];
  onClose: () => void;
  onMade: () => void;
}) {
  const t = useTranslations('payrollOutputs.bank.makeDialog');
  const tp = useTranslations('payrollOutputs.bank.problems');
  const errorText = useErrorText();
  const today = useOrgToday();
  const layouts = trpc.payrollOutputs.layouts.list.useQuery(undefined, { retry: false });
  const [layoutId, setLayoutId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [valueDate, setValueDate] = useState(today);
  const accounts = trpc.payrollOutputs.bank.accounts.useQuery(
    { runId, onDate: valueDate },
    { retry: false },
  );
  const [outcome, setOutcome] = useState<
    | { kind: 'missing'; people: { personId: string; name: string }[] }
    | { kind: 'problems'; problems: { code: string; field: string; name: string | null }[] }
    | { kind: 'nothing' }
    | null
  >(null);
  const usable = (layouts.data ?? []).filter((l) => l.active);
  const layout = layoutId || usable[0]?.id || '';
  const account = accountId || accounts.data?.[0]?.id || '';
  const lost = useLostRefusal(errorText);
  const generate = trpc.payrollOutputs.bank.generate.useMutation({
    onError: lost.onError,
    onSuccess: (result) => {
      if (result.ok) {
        toast({ title: t('made', { count: result.files.length }), tone: 'positive' });
        onMade();
        return;
      }
      if (lost.gone())
        toast({
          title: t(
            result.reason === 'missing_accounts'
              ? 'missingTitle'
              : result.reason === 'file_problems'
                ? 'problemsTitle'
                : 'nothing',
          ),
          tone: 'negative',
        });
      if (result.reason === 'missing_accounts')
        setOutcome({ kind: 'missing', people: result.people });
      else if (result.reason === 'file_problems')
        setOutcome({ kind: 'problems', problems: result.problems });
      else setOutcome({ kind: 'nothing' });
    },
  });
  const ready = !!layout && !!account && /^\d{4}-\d{2}-\d{2}$/.test(valueDate);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={personIds.length > 0 ? t('reissueTitle') : t('title')}
        description={
          personIds.length > 0 ? t('reissueText', { count: personIds.length }) : t('text')
        }
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={generate.isPending}
              onClick={() => {
                setOutcome(null);
                generate.mutate({
                  runId,
                  layoutId: layout,
                  debitAccountId: account,
                  valueDate,
                  ...(personIds.length > 0 ? { personIds } : {}),
                });
              }}
              data-testid="make-file-confirm"
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {/* A layout or account list that did not load is said so, with a retry: an empty list
              would read as "no layout" or "no company bank account". */}
          {generate.isError && <Banner tone="negative" title={errorText(generate.error)} />}
          {layouts.isError && <LoadError query={layouts} />}
          {accounts.isError && <LoadError query={accounts} />}
          <Field label={t('layout')}>
            <Select
              aria-label={t('layout')}
              value={layout}
              onValueChange={setLayoutId}
              options={usable.map((l) => ({ value: l.id, label: l.name }))}
              disabled={layouts.isLoadingError}
            />
          </Field>
          <Field label={t('valueDate')} hint={t('valueDateHint')}>
            <DatePicker
              value={valueDate || null}
              onValueChange={(d) => setValueDate(d ?? '')}
              today={today}
            />
          </Field>
          <Field label={t('account')}>
            <Select
              aria-label={t('account')}
              value={account}
              onValueChange={setAccountId}
              options={(accounts.data ?? []).map((a) => ({
                value: a.id,
                label: `${a.accountName} · ${a.bankName} · ${a.masked}`,
              }))}
              placeholder={t('noAccount')}
              disabled={accounts.isLoadingError}
            />
          </Field>
          {outcome?.kind === 'missing' && (
            <Banner tone="negative" title={t('missingTitle')}>
              <p>{t('missingText')}</p>
              <ul className="mt-2 list-disc pl-5" data-testid="missing-accounts">
                {outcome.people.map((p) => (
                  <li key={p.personId}>{p.name}</li>
                ))}
              </ul>
            </Banner>
          )}
          {outcome?.kind === 'problems' && (
            <Banner tone="negative" title={t('problemsTitle')}>
              <ul className="mt-2 list-disc pl-5" data-testid="file-problems">
                {outcome.problems.map((p, i) => (
                  <li key={i}>
                    {tp('line', {
                      name: p.name ?? '',
                      what: tp(p.code as 'TOO_LONG'),
                      field: p.field,
                    })}
                  </li>
                ))}
              </ul>
            </Banner>
          )}
          {outcome?.kind === 'nothing' && <Banner tone="info" title={t('nothing')} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RecordDialog({
  payment,
  onClose,
  onDone,
}: {
  payment: PaymentRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('payrollOutputs.bank.recordDialog');
  const errorText = useErrorText();
  const today = useOrgToday();
  const [status, setStatus] = useState<'paid' | 'failed' | 'returned'>('paid');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(today);
  const lost = useLostRefusal(errorText);
  const record = trpc.payrollOutputs.payments.record.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      onDone();
      onClose();
    },
  });
  const needsReason = status !== 'paid';
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('title', { name: payment.personName })}
        description={t('text', { reference: payment.reference })}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!date || (needsReason && reason.trim().length < 3)}
              loading={record.isPending}
              onClick={() =>
                record.mutate({
                  paymentId: payment.id,
                  status,
                  date,
                  ...(needsReason ? { reason: reason.trim() } : {}),
                })
              }
              data-testid="record-confirm"
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {record.isError && <Banner tone="negative" title={errorText(record.error)} />}
          <Field label={t('status')}>
            <Select
              aria-label={t('status')}
              value={status}
              onValueChange={(v) => setStatus(v as typeof status)}
              options={(['paid', 'failed', 'returned'] as const).map((s) => ({
                value: s,
                label: t(`s.${s}`),
              }))}
            />
          </Field>
          <Field label={t('date')}>
            <DatePicker
              value={date || null}
              onValueChange={(d) => setDate(d ?? '')}
              max={today}
              today={today}
            />
          </Field>
          {needsReason && (
            <Field label={t('reason')} hint={t('reasonHint')}>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={200}
                spellCheck={false}
                autoComplete="off"
                data-testid="record-reason"
              />
            </Field>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ImportDialog({
  runId,
  onClose,
  onDone,
}: {
  runId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('payrollOutputs.bank.importDialog');
  const errorText = useErrorText();
  const layouts = trpc.payrollOutputs.layouts.list.useQuery(undefined, { retry: false });
  const usable = useMemo(
    () => (layouts.data ?? []).filter((l) => l.active && l.definition.response),
    [layouts.data],
  );
  const [layoutId, setLayoutId] = useState('');
  const [text, setText] = useState('');
  const layout = layoutId || usable[0]?.id || '';
  const lost = useLostRefusal(errorText);
  const run = trpc.payrollOutputs.payments.importResponse.useMutation({
    onError: lost.onError,
    onSuccess: (result, input) => {
      if (input.commit && !result.committed && lost.gone())
        toast({ title: t('notSaved'), tone: 'negative' });
      if (result.committed) {
        toast({ title: t('done', { count: result.applied }), tone: 'positive' });
        onDone();
        onClose();
      }
    },
  });
  const preview = run.data && !run.data.committed ? run.data : null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('text')}
        size="lg"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              disabled={!layout || !text}
              loading={run.isPending && run.variables?.commit === false}
              onClick={() => run.mutate({ runId, layoutId: layout, text, commit: false })}
              data-testid="import-preview"
            >
              {t('preview')}
            </Button>
            <Button
              variant="primary"
              disabled={
                !preview || preview.problems.length > 0 || preview.unknownReferences.length > 0
              }
              loading={run.isPending && run.variables?.commit === true}
              onClick={() => run.mutate({ runId, layoutId: layout, text, commit: true })}
              data-testid="import-commit"
            >
              {t('commit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {run.isError && <Banner tone="negative" title={errorText(run.error)} />}
          <Field label={t('layout')}>
            <Select
              aria-label={t('layout')}
              value={layout}
              onValueChange={setLayoutId}
              options={usable.map((l) => ({ value: l.id, label: l.name }))}
              placeholder={t('noLayout')}
            />
          </Field>
          <Field label={t('file')} hint={t('fileHint')}>
            <input
              type="file"
              accept=".csv,.txt,text/plain,text/csv"
              aria-label={t('file')}
              data-testid="import-file"
              className="text-callout"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                setText(f ? await f.text() : '');
              }}
            />
          </Field>
          {preview && (
            <div data-testid="import-preview-result" className="flex flex-col gap-2">
              <p className="text-callout">{t('previewCount', { count: preview.rows.length })}</p>
              {preview.unknownReferences.length > 0 && (
                <Banner
                  tone="negative"
                  title={t('unknown', { count: preview.unknownReferences.length })}
                />
              )}
              {preview.problems.length > 0 && (
                <Banner tone="negative" title={t('problems', { count: preview.problems.length })} />
              )}
              <ul className="max-h-48 overflow-y-auto rounded-control border border-border p-2 text-callout">
                {preview.rows.map((r) => (
                  <li key={r.reference} className="flex justify-between gap-3 py-1">
                    <span>{r.personName}</span>
                    <span className="text-text-2">{t(`s.${r.status}`)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
