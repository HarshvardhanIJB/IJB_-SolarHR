'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DescriptionList,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  MonthPicker,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Stagger,
  StatTile,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Download, Plus } from 'lucide-react';
import { saveLink } from '../payroll-outputs/hooks';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  BONUS_TONE,
  useDayLabel,
  useErrorText,
  useMoney,
  useMonthLabel,
  useSettlementAccess,
  type BonusRunView,
} from './hooks';
import { RevealGate } from './reveal';
import { SettlementsSectionNav } from './section-nav';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';

const rateOk = (v: string) => /^\d{1,2}(\.\d{1,2})?$/.test(v);
const nextMonth = (date: string) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/** The statutory bonus runs: one per legal entity and accounting year, where each stands. */
export function BonusRunsPage() {
  const t = useTranslations('settlements.bonus');
  const ts = useTranslations('settlements.bonusStatus');
  const errorText = useErrorText();
  const access = useSettlementAccess();
  const month = useMonthLabel();
  const runs = trpc.settlements.bonus.list.useQuery(undefined, { retry: false });
  const [creating, setCreating] = useState(false);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.bonusPrepare ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setCreating(true)}
              data-testid="new-bonus-run"
            >
              {t('openRun')}
            </Button>
          ) : undefined
        }
      />
      <SettlementsSectionNav />
      {runs.isLoading && <Skeleton className="h-48" rounded="card" />}
      {runs.isError && <LoadError query={runs} title={errorText(runs.error)} />}
      {runs.data && runs.data.length === 0 && (
        <EmptyState illustration="chart" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {runs.data && runs.data.length > 0 && (
        <div data-testid="bonus-runs">
          <Stagger as="ul" className="flex flex-col gap-3" role="list">
            {runs.data.map((run) => (
              <Card
                key={run.id}
                interactive
                padding="md"
                data-testid="bonus-run-row"
                data-status={run.status}
              >
                <Link
                  href={`/staff/payroll/bonus/${run.id}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
                >
                  <span className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                    <span className="block text-headline sm:truncate">
                      {t('runTitle', {
                        from: run.yearFrom.slice(0, 4),
                        to: run.yearTo.slice(0, 4),
                      })}
                    </span>
                    <span className="block text-callout text-text-2">{run.entityName}</span>
                  </span>
                  <span className="text-callout text-text-2">
                    {t('people', { count: run.personCount, eligible: run.eligibleCount })}
                  </span>
                  <span className="text-callout text-text-2">
                    {t('payWith', { month: month(run.payMonth, true) })}
                  </span>
                  <Badge tone={BONUS_TONE[run.status]}>{ts(run.status)}</Badge>
                </Link>
              </Card>
            ))}
          </Stagger>
        </div>
      )}
      {creating && <NewRunDialog onClose={() => setCreating(false)} />}
    </Page>
  );
}

function NewRunDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('settlements.bonus.new');
  const errorText = useErrorText();
  const router = useRouter();
  const orgToday = useOrgToday();
  const utils = trpc.useUtils();
  const options = trpc.settlements.bonus.options.useQuery(undefined, { retry: false });
  const year = options.data?.lastYear;
  const limits = trpc.settlements.bonus.limits.useQuery(
    { yearTo: year?.to ?? '2000-01-01' },
    { retry: false, enabled: !!year },
  );
  const [entityId, setEntityId] = useState('');
  const [rate, setRate] = useState('');
  const [exGratia, setExGratia] = useState(true);
  const [payMonth, setPayMonth] = useState('');
  const entity = entityId || options.data?.entities[0]?.id || '';
  const rateValue = rate || limits.data?.defaultRate || '';
  const payValue = payMonth || (year ? nextMonth(year.to) : '');
  const create = trpc.settlements.bonus.create.useMutation({
    onSuccess: (run) => {
      toast({ title: t('created'), tone: 'positive' });
      void utils.settlements.invalidate();
      router.push(`/staff/payroll/bonus/${run.id}`);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const ready = !!entity && !!year && rateOk(rateValue) && /^\d{4}-\d{2}$/.test(payValue);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('title')}
        description={
          year ? t('text', { from: year.from.slice(0, 4), to: year.to.slice(0, 4) }) : undefined
        }
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={create.isPending}
              data-testid="bonus-create"
              onClick={() =>
                year &&
                create.mutate({
                  legalEntityId: entity,
                  yearOf: year.from,
                  ratePercent: rateValue,
                  exGratia,
                  payMonth: `${payValue}-01`,
                })
              }
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('entity')}>
            <Select
              value={entity}
              onValueChange={setEntityId}
              options={(options.data?.entities ?? []).map((e) => ({ value: e.id, label: e.name }))}
              aria-label={t('entity')}
            />
          </Field>
          <Field
            label={t('rate')}
            hint={
              limits.data
                ? t('rateHint', { min: limits.data.minimumRate, max: limits.data.maximumRate })
                : undefined
            }
          >
            <Input
              inputMode="decimal"
              value={rateValue}
              onChange={(e) => setRate(e.target.value)}
              trailing="%"
              data-testid="bonus-rate"
            />
          </Field>
          <Field label={t('payMonth')} hint={t('payMonthHint')}>
            <MonthPicker
              clearable={false}
              value={payValue || null}
              onValueChange={(m) => setPayMonth(m ?? '')}
              today={orgToday}
            />
          </Field>
          <Checkbox
            checked={exGratia}
            onCheckedChange={(v) => setExGratia(v === true)}
            label={t('exGratia')}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One bonus run: totals, the choices, the eligibility list with reasons and the bonus register. */
export function BonusRunPage({ runId }: { runId: string }) {
  const t = useTranslations('settlements.bonus.run');
  const ts = useTranslations('settlements.bonusStatus');
  const tm = useTranslations('settlements.gratuity');
  const errorText = useErrorText();
  const money = useMoney();
  const month = useMonthLabel();
  const day = useDayLabel();
  const utils = trpc.useUtils();
  // Each person's figures open with a reason (logged); the totals are always shown.
  const [reason, setReason] = useState<string | null>(null);
  const run = trpc.settlements.bonus.get.useQuery(
    { runId, ...(reason ? { reveal: { reason } } : {}) },
    // A revealed fetch is logged: no refetch on focus or reconnect.
    { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
  );
  const [backing, setBacking] = useState(false);
  const done = (title: string) => () => {
    toast({ title, tone: 'positive' });
    void utils.settlements.invalidate();
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const compute = trpc.settlements.bonus.compute.useMutation({
    onSuccess: done(t('computed')),
    onError: fail,
  });
  const send = trpc.settlements.bonus.send.useMutation({
    onSuccess: done(t('sent')),
    onError: fail,
  });
  const approve = trpc.settlements.bonus.approve.useMutation({
    onSuccess: done(t('approved')),
    onError: fail,
  });
  const cancel = trpc.settlements.bonus.cancel.useMutation({
    onSuccess: done(t('cancelled')),
    onError: fail,
  });
  const exportRegister = trpc.settlements.bonus.exportRegister.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: fail,
  });
  if (run.isLoading)
    return (
      <Page>
        <Skeleton className="h-96" rounded="card" />
      </Page>
    );
  if (run.isLoadingError || !run.data)
    return (
      <Page>
        <LoadError query={run} title={errorText(run.error)} />
      </Page>
    );
  const r = run.data;
  return (
    <Page>
      <PageHeader
        title={t('title', { from: r.yearFrom.slice(0, 4), to: r.yearTo.slice(0, 4) })}
        subtitle={r.entityName}
        back={{ href: '/staff/payroll/bonus', label: t('back') }}
        meta={<Badge tone={BONUS_TONE[r.status]}>{ts(r.status)}</Badge>}
      />
      {/* A refresh that failed leaves the run on screen with the error above it. */}
      {run.isError && (
        <div className="mb-6">
          <LoadError query={run} title={errorText(run.error)} />
        </div>
      )}
      <div className="flex flex-col gap-6">
        {r.payLate && (
          <div data-testid="bonus-pay-late">
            <Banner tone="warning" title={t('payLate')} />
          </div>
        )}
        {r.minimumWageUnknown > 0 && (
          <div data-testid="bonus-minimum-wage">
            <Banner
              tone="warning"
              title={t('minimumWageUnknown', { count: r.minimumWageUnknown })}
            />
          </div>
        )}
        {r.stale && (
          <div data-testid="bonus-stale">
            <Banner tone="warning" title={t('stale')} />
          </div>
        )}
        {r.status === 'draft' && r.sentBackComment && (
          <Banner tone="warning" title={t('sentBack')}>
            {r.sentBackComment}
          </Banner>
        )}
        {r.totals && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="bonus-totals">
            {/* A total that is one person's figure stays hidden until a reason is given. */}
            <StatTile
              label={t('totalBonus')}
              value={BigInt(r.totals.bonus ?? '0')}
              format={(v) => (r.totals?.bonus === null ? tm('masked') : money(String(v)))}
            />
            <StatTile
              label={t('totalExGratia')}
              value={BigInt(r.totals.exGratia ?? '0')}
              format={(v) => (r.totals?.exGratia === null ? tm('masked') : money(String(v)))}
            />
            <StatTile
              label={t('eligible')}
              value={r.totals.eligible}
              hint={t('ofPeople', { count: r.totals.people })}
            />
          </div>
        )}
        <Card padding="md">
          <CardHeader title={t('choices')} />
          <DescriptionList
            columns={2}
            items={[
              {
                label: t('rate'),
                value: t('rateValue', {
                  rate: r.ratePercent,
                  min: r.minimumRate,
                  max: r.maximumRate,
                }),
              },
              { label: t('exGratiaChoice'), value: r.exGratia ? t('yes') : t('no') },
              { label: t('payWith'), value: month(r.payMonth, true) },
              { label: t('dueOn'), value: r.dueOn ? day(r.dueOn) : '' },
              ...(r.preparedBy ? [{ label: t('preparedBy'), value: r.preparedBy }] : []),
              ...(r.approvedBy ? [{ label: t('approvedBy'), value: r.approvedBy }] : []),
            ]}
          />
          {r.status === 'draft' && r.can.compute && <ChoicesForm run={r} />}
        </Card>
        <div className="flex flex-wrap gap-2" data-testid="bonus-actions">
          {r.can.compute && (
            <Button
              loading={compute.isPending}
              onClick={() => compute.mutate({ runId })}
              data-testid="bonus-compute"
            >
              {t('compute')}
            </Button>
          )}
          {r.can.compute && (
            <Button
              variant="primary"
              disabled={!r.can.send}
              loading={send.isPending}
              onClick={() => send.mutate({ runId })}
              data-testid="bonus-send"
            >
              {t('send')}
            </Button>
          )}
          {r.can.approve && (
            <>
              <Button
                variant="primary"
                loading={approve.isPending}
                onClick={() => approve.mutate({ runId })}
                data-testid="bonus-approve"
              >
                {t('approve')}
              </Button>
              <Button onClick={() => setBacking(true)}>{t('sendBack')}</Button>
            </>
          )}
          {r.register.length > 0 && reason && (
            <Button
              leading={<Download />}
              loading={exportRegister.isPending}
              onClick={() => exportRegister.mutate({ runId, reason })}
              data-testid="bonus-register-download"
            >
              {t('downloadRegister')}
            </Button>
          )}
          {r.can.cancel && (
            <Button
              variant="ghost"
              loading={cancel.isPending}
              onClick={() => cancel.mutate({ runId })}
            >
              {t('cancel')}
            </Button>
          )}
        </div>
        {!r.revealed && r.register.length > 0 && (
          <RevealGate testId="reveal-bonus" title={t('revealTitle')} onReveal={setReason} />
        )}
        <Register run={r} />
        {r.unpaid.length > 0 && <NotYetPaid run={r} />}
      </div>
      {backing && <SendBackDialog runId={runId} onClose={() => setBacking(false)} />}
    </Page>
  );
}

/**
 * Each payable person not yet paid: who has committed to pay them (a payroll run or a final
 * settlement), or, when nobody has, the one action that gets them paid.
 */
function NotYetPaid({ run }: { run: BonusRunView }) {
  const t = useTranslations('settlements.bonus.unpaid');
  const ts = useTranslations('settlements.status');
  const tp = useTranslations('settlements.problem');
  // What blocks a draft settlement: a gather problem by its words, an engine issue generically.
  const blocker = (code: string) =>
    code.startsWith('ENGINE:')
      ? t('blockedEngine')
      : tp.has(code as never)
        ? tp(code as never)
        : tp('other');
  const month = useMonthLabel();
  return (
    <Card padding="md" data-testid="bonus-unpaid">
      <CardHeader title={t('title', { count: run.unpaid.length })} subtitle={t('text')} />
      <ul className="flex flex-col divide-y divide-border">
        {run.unpaid.map((u) => (
          <li
            key={u.personId}
            className="flex flex-col gap-1 py-2"
            data-testid="unpaid-row"
            data-claim={u.claim?.kind ?? 'none'}
            data-action={u.action ?? ''}
            data-cannot={u.cannot ?? ''}
          >
            <span className="text-body">{u.name}</span>
            <span className="text-callout text-text-2">
              {u.claim?.kind === 'settlement'
                ? t('claim.settlement', { status: ts(u.claim.status as 'draft') })
                : u.claim?.kind === 'run'
                  ? u.claim.held
                    ? t('claim.held', { month: month(u.claim.month, true) })
                    : t(
                        `claim.${u.claim.runKind === 'supplementary' ? 'supplementary' : 'regular'}`,
                        {
                          month: month(u.claim.month, true),
                        },
                      )
                  : u.claim?.kind === 'elsewhere'
                    ? t('claim.elsewhere')
                    : u.action
                      ? t(`action.${u.action}`, { month: month(run.payMonth, true) })
                      : u.cannot
                        ? t(`cannot.${u.cannot}`, { month: month(run.payMonth, true) })
                        : null}
            </span>
            {u.blockedBy.length > 0 && (
              <ul
                className="list-disc pl-5 text-callout text-text-2"
                data-testid="unpaid-blocked-by"
              >
                {u.blockedBy.map((code) => (
                  <li key={code}>{blocker(code)}</li>
                ))}
              </ul>
            )}
            {/* WP-39: someone who left before the pay month is paid after exit by a supplementary run. */}
            {u.action === 'after_exit_start_run' && u.payGroupId && (
              <Link
                href={`/staff/payroll?new=supplementary&group=${encodeURIComponent(u.payGroupId)}&month=${run.payMonth.slice(0, 7)}&add=${encodeURIComponent(u.personId)}`}
                className="text-callout text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                data-testid="unpaid-start-run"
              >
                {t('startRun')}
              </Link>
            )}
            {(u.action === 'after_exit_add_to_run' ||
              u.action === 'after_exit_compute_run' ||
              u.action === 'after_exit_include_again') &&
              u.runId && (
                <Link
                  href={
                    u.action === 'after_exit_add_to_run'
                      ? `/staff/payroll/runs/${encodeURIComponent(u.runId)}?tab=people&add=${encodeURIComponent(u.personId)}`
                      : `/staff/payroll/runs/${encodeURIComponent(u.runId)}?tab=people`
                  }
                  className="text-callout text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                  data-testid="unpaid-open-run"
                >
                  {t('openRun')}
                </Link>
              )}
            {u.settlementId && (
              <Link
                href={`/staff/payroll/settlements/${u.settlementId}`}
                className="text-callout text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {/* Blocked: the way forward is on the settlement (fix the cause, compute again). */}
                {t(u.cannot === 'settlement_blocked' ? 'openToFix' : 'openSettlement')}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ChoicesForm({ run }: { run: BonusRunView }) {
  const t = useTranslations('settlements.bonus.run');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const orgToday = useOrgToday();
  const [rate, setRate] = useState(run.ratePercent);
  const [exGratia, setExGratia] = useState(run.exGratia);
  const [payMonth, setPayMonth] = useState(run.payMonth.slice(0, 7));
  const update = trpc.settlements.bonus.update.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.settlements.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <div className="mt-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
      <Field label={t('rate')}>
        <Input
          inputMode="decimal"
          value={rate}
          onChange={(e) => setRate(e.target.value)}
          trailing="%"
        />
      </Field>
      <Field label={t('payWith')}>
        <MonthPicker
          clearable={false}
          value={payMonth || null}
          onValueChange={(m) => setPayMonth(m ?? '')}
          today={orgToday}
        />
      </Field>
      <div className="flex flex-col gap-2">
        <Checkbox
          checked={exGratia}
          onCheckedChange={(v) => setExGratia(v === true)}
          label={t('exGratiaChoice')}
        />
        <Button
          disabled={!rateOk(rate) || !/^\d{4}-\d{2}$/.test(payMonth)}
          loading={update.isPending}
          onClick={() =>
            update.mutate({
              runId: run.id,
              ratePercent: rate,
              exGratia,
              payMonth: `${payMonth}-01`,
            })
          }
        >
          {t('save')}
        </Button>
      </div>
    </div>
  );
}

function Register({ run }: { run: BonusRunView }) {
  const t = useTranslations('settlements.bonus.register');
  const to = useTranslations('settlements.bonus.outcome');
  const tx = useTranslations('settlements.parts.exclusion');
  const tg = useTranslations('settlements.gratuity');
  const money = useMoney();
  const month = useMonthLabel();
  const shown = (v: string | null) => (v === null ? tg('masked') : money(v));
  if (run.register.length === 0)
    return (
      <EmptyState
        compact
        illustration="people"
        title={t('emptyTitle')}
        description={t('emptyText')}
      />
    );
  return (
    <Card padding="none" data-testid="bonus-register">
      <div className="px-4 pt-4">
        <CardHeader title={t('title')} subtitle={t('subtitle')} />
      </div>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t('title')}>
        <table className="w-full min-w-[720px] text-callout">
          <caption className="sr-only">{t('title')}</caption>
          <thead>
            <tr className="border-b border-border text-left text-text-2">
              <th scope="col" className="px-4 py-2 font-medium">
                {t('name')}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t('outcome')}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t('months')}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t('days')}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t('wages')}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t('bonus')}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t('exGratia')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {run.register.map((row) => (
              <tr key={row.personId} data-testid="register-row" data-outcome={row.outcome}>
                <th scope="row" className="px-4 py-2 text-left font-normal">
                  {row.name}
                </th>
                <td className="px-4 py-2">
                  <span className="block">{to(row.outcome)}</span>
                  {row.exclusion && (
                    <span className="block text-caption text-text-2">
                      {tx.has(row.exclusion as never) ? tx(row.exclusion as never) : tx('no_wages')}
                    </span>
                  )}
                  {row.paidIn &&
                    // WP-39: the payroll run that paid the row (a link only for who may open it).
                    (() => {
                      const words = t(
                        `paidIn.${row.paidIn.kind === 'supplementary' ? 'supplementary' : 'regular'}`,
                        { month: month(row.paidIn.month, true) },
                      );
                      return row.paidIn.runId ? (
                        <Link
                          href={`/staff/payroll/runs/${encodeURIComponent(row.paidIn.runId)}`}
                          className="block text-caption text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                          data-testid="register-paid-in"
                        >
                          {words}
                        </Link>
                      ) : (
                        <span
                          className="block text-caption text-text-2"
                          data-testid="register-paid-in"
                        >
                          {words}
                        </span>
                      );
                    })()}
                  {row.atExit && (
                    // Paid pro rata at exit; this row's figures are at the run's declared rate.
                    <span className="block text-caption text-text-2" data-testid="register-at-exit">
                      {t('atExit', {
                        bonus: shown(row.atExit.bonus),
                        rate: row.atExit.ratePercent,
                        shortfall: shown(row.atExit.shortfall),
                      })}
                    </span>
                  )}
                </td>
                <td className="num px-4 py-2 text-right">{row.months}</td>
                <td className="num px-4 py-2 text-right">{row.daysWorked}</td>
                <td className="num px-4 py-2 text-right">{shown(row.bonusWages)}</td>
                <td className="num px-4 py-2 text-right">{shown(row.bonus)}</td>
                <td className="num px-4 py-2 text-right">{shown(row.exGratia)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function SendBackDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const t = useTranslations('settlements.dialog');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [text, setText] = useState('');
  const back = trpc.settlements.bonus.sendBack.useMutation({
    onSuccess: () => {
      void utils.settlements.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('sendBack.title')}
        description={t('sendBack.text')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('close')}</Button>
            <Button
              variant="primary"
              disabled={text.trim().length < 3}
              loading={back.isPending}
              onClick={() => back.mutate({ runId, comment: text.trim() })}
            >
              {t('sendBack.action')}
            </Button>
          </>
        }
      >
        <Field label={t('sendBack.label')}>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={500}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}
