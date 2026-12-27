'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DataTable,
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
  TabPanel,
  Tabs,
  createDataTableColumns,
  useIsPhone,
  Checkbox,
  toast,
  type DataTableColumn,
} from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { ClaimsTable } from './claims-table';
import { saveText, useDay, useErrorText, useExpenseAccess, useMoney } from './hooks';
import type { ClaimSummary } from './hooks';
import { LoadError } from '../load-error';

const col = createDataTableColumns<ClaimSummary>();
const MODES = ['bank_transfer', 'upi', 'cheque', 'cash'] as const;

/**
 * Payments (EXP-10): approved claims waiting to be paid. Each is paid with salary (it reaches the
 * next regular payroll run of its legal entity as its own lines) or separately (a batch with a
 * date, a mode and a reference). The paper originals are marked received here when policy needs
 * them first. Below: what was paid, and the Tally export of paid claims.
 */
export function PaymentsPage() {
  const t = useTranslations('expenses.payments');
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const access = useExpenseAccess();
  const utils = trpc.useUtils();
  const queue = trpc.expenses.pay.queue.useQuery(undefined, { retry: false });
  const paid = trpc.expenses.claims.list.useQuery(
    { status: ['paid'] },
    { retry: false, enabled: access.read },
  );
  const [payOpen, setPayOpen] = useState<string[] | null>(null);
  const [originalsFor, setOriginalsFor] = useState<ClaimSummary | null>(null);
  const [paidOn, setPaidOn] = useState<string | null>(null);
  const [mode, setMode] = useState<(typeof MODES)[number]>('bank_transfer');
  const [reference, setReference] = useState('');
  const [receivedOn, setReceivedOn] = useState<string | null>(null);
  const today = queue.data?.today ?? '';
  const phone = useIsPhone();
  const [selected, setSelected] = useState<string[]>([]);

  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const refresh = () => {
    void utils.expenses.pay.queue.invalidate();
    void utils.expenses.claims.list.invalidate();
  };
  const route = trpc.expenses.pay.route.useMutation({ onSuccess: refresh, onError: fail });
  const chooseRoute = route.mutate;
  const separate = trpc.expenses.pay.separate.useMutation({
    onSuccess: (r) => {
      setPayOpen(null);
      setSelected([]);
      setReference('');
      toast({
        title: t('paidToast', { count: r.claims, total: money(r.totalPaise) }),
        tone: 'positive',
      });
      refresh();
    },
    onError: fail,
  });
  const originals = trpc.expenses.pay.originals.useMutation({
    onSuccess: () => {
      setOriginalsFor(null);
      toast({ title: t('originalsSaved'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });

  const columns = useMemo(
    () =>
      [
        col.accessor((r) => `${r.serial ?? ''} ${r.purpose}`, {
          id: 'claim',
          header: t('claim'),
          meta: { label: t('claim'), primary: true },
          cell: (info) => (
            <Link
              href={`/staff/expenses/claims/${info.row.original.id}`}
              className="flex flex-col rounded-control outline-none hover:underline focus-visible:ring-3 focus-visible:ring-accent-soft"
              data-testid="pay-row"
              data-id={info.row.original.id}
            >
              <span className="text-callout">{info.row.original.personName}</span>
              <span className="text-caption text-text-2">{info.row.original.serial}</span>
            </Link>
          ),
        }),
        col.accessor((r) => (r.approvedPaise ?? '').padStart(15, '0'), {
          id: 'amount',
          header: t('amount'),
          meta: { label: t('amount'), align: 'right' },
          cell: (info) => <span className="num">{money(info.row.original.approvedPaise)}</span>,
        }),
        col.accessor((r) => (r.taxablePaise ?? '').padStart(15, '0'), {
          id: 'taxable',
          header: t('taxable'),
          meta: { label: t('taxable'), align: 'right' },
          cell: (info) => <span className="num">{money(info.row.original.taxablePaise)}</span>,
        }),
        col.accessor((r) => String(r.originalsRequired && !r.originalsReceived), {
          id: 'originals',
          header: t('originals'),
          meta: { label: t('originals') },
          cell: (info) => {
            const r = info.row.original;
            if (!r.originalsRequired)
              return <span className="text-text-2">{t('originalsNotNeeded')}</span>;
            if (r.originalsReceived)
              return (
                <Badge tone="positive" icon={false}>
                  {t('originalsIn')}
                </Badge>
              );
            return access.originals ? (
              <Button
                size="sm"
                onClick={() => {
                  setOriginalsFor(r);
                  setReceivedOn(today);
                }}
                data-testid="mark-originals"
              >
                {t('markOriginals')}
              </Button>
            ) : (
              <Badge tone="warning" icon={false}>
                {t('originalsWaiting')}
              </Badge>
            );
          },
        }),
        col.accessor((r) => r.route ?? '', {
          id: 'route',
          header: t('route'),
          meta: { label: t('route') },
          cell: (info) => {
            const r = info.row.original;
            return (
              <Select
                aria-label={t('routeFor', { name: r.personName })}
                placeholder={t('chooseRoute')}
                options={[
                  { value: 'separate', label: t('routeSeparate') },
                  { value: 'salary', label: t('routeSalary') },
                ]}
                {...(r.route ? { value: r.route } : {})}
                onValueChange={(v) =>
                  chooseRoute({ claimId: r.id, route: v as 'salary' | 'separate' })
                }
                className="min-w-40"
              />
            );
          },
        }),
      ] as DataTableColumn<ClaimSummary>[],
    [t, money, access.originals, chooseRoute, today],
  );

  return (
    <Page width="full">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: '/staff/expenses', label: t('back') }}
      />
      <Tabs
        aria-label={t('title')}
        defaultValue="ready"
        items={[
          { value: 'ready', label: t('tabReady'), count: queue.data?.claims.length ?? 0 },
          ...(access.read ? [{ value: 'paid', label: t('tabPaid') }] : []),
          ...(access.tally ? [{ value: 'tally', label: t('tabTally') }] : []),
        ]}
      >
        <TabPanel value="ready">
          {queue.isError && <LoadError query={queue} title={errorText(queue.error)} />}
          {queue.isLoadingError ? null : queue.isLoading ? (
            <Skeleton className="h-48" rounded="card" />
          ) : phone ? (
            <PhoneList
              claims={queue.data?.claims ?? []}
              selected={selected}
              onSelect={(id, on) =>
                setSelected((cur) => (on ? [...cur, id] : cur.filter((x) => x !== id)))
              }
              onPay={() => {
                setPayOpen(selected);
                setPaidOn(today);
              }}
              onOriginals={(r) => {
                setOriginalsFor(r);
                setReceivedOn(today);
              }}
              onRoute={(id, route) => chooseRoute({ claimId: id, route })}
              canOriginals={access.originals}
            />
          ) : (
            <DataTable<ClaimSummary>
              data={queue.data?.claims ?? []}
              columns={columns}
              getRowId={(r) => r.id}
              label={t('tabReady')}
              empty={
                <EmptyState
                  illustration="documents"
                  title={t('emptyTitle')}
                  description={t('emptyText')}
                />
              }
              bulkActions={(ids, clear) => (
                <Button
                  variant="primary"
                  onClick={() => {
                    setPayOpen(ids);
                    setPaidOn(today);
                    clear();
                  }}
                  data-testid="pay-selected"
                >
                  {t('paySelected', { count: ids.length })}
                </Button>
              )}
            />
          )}
        </TabPanel>
        {access.read && (
          <TabPanel value="paid">
            {paid.isLoading && <Skeleton className="h-48" rounded="card" />}
            {paid.isError && <LoadError query={paid} title={errorText(paid.error)} />}
            {paid.data && (
              <ClaimsTable
                claims={paid.data.claims}
                hrefOf={(id) => `/staff/expenses/claims/${id}`}
                showPerson
                label={t('tabPaid')}
                empty={
                  <EmptyState
                    illustration="documents"
                    title={t('paidEmptyTitle')}
                    description={t('paidEmptyText')}
                  />
                }
              />
            )}
          </TabPanel>
        )}
        {access.tally && (
          <TabPanel value="tally">
            <TallyPanel today={today} />
          </TabPanel>
        )}
      </Tabs>

      <Dialog open={payOpen !== null} onOpenChange={(open) => !open && setPayOpen(null)}>
        <DialogContent
          title={t('payTitle', { count: payOpen?.length ?? 0 })}
          description={t('payText')}
          footer={
            <>
              <Button variant="ghost" onClick={() => setPayOpen(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                loading={separate.isPending}
                disabled={!paidOn || reference.trim().length < 3}
                onClick={() =>
                  payOpen &&
                  paidOn &&
                  separate.mutate({ claimIds: payOpen, paidOn, mode, reference })
                }
                data-testid="confirm-payment"
              >
                {t('recordPayment')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <Field label={t('paidOn')} required>
              <DatePicker
                aria-label={t('paidOn')}
                value={paidOn}
                max={today}
                today={today}
                onValueChange={setPaidOn}
              />
            </Field>
            <Field label={t('mode')} required>
              <Select
                aria-label={t('mode')}
                options={MODES.map((m) => ({ value: m, label: t(`mode_${m}` as never) }))}
                value={mode}
                onValueChange={(v) => setMode(v as (typeof MODES)[number])}
              />
            </Field>
            <Field label={t('reference')} required hint={t('referenceHint')}>
              <Input
                value={reference}
                maxLength={60}
                onChange={(e) => setReference(e.target.value)}
                data-testid="payment-reference"
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={originalsFor !== null} onOpenChange={(open) => !open && setOriginalsFor(null)}>
        <DialogContent
          title={t('originalsTitle')}
          description={t('originalsText', { serial: originalsFor?.serial ?? '' })}
          footer={
            <>
              <Button variant="ghost" onClick={() => setOriginalsFor(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                loading={originals.isPending}
                disabled={!receivedOn}
                onClick={() =>
                  originalsFor &&
                  receivedOn &&
                  originals.mutate({ claimId: originalsFor.id, receivedOn })
                }
                data-testid="confirm-originals"
              >
                {t('markReceived')}
              </Button>
            </>
          }
        >
          <Field label={t('receivedOn')} required>
            <DatePicker
              aria-label={t('receivedOn')}
              value={receivedOn}
              max={today}
              today={today}
              onValueChange={setReceivedOn}
            />
          </Field>
        </DialogContent>
      </Dialog>
      <span className="sr-only">{day(today)}</span>
    </Page>
  );
}

function TallyPanel({ today }: { today: string }) {
  const t = useTranslations('expenses.tally');
  const errorText = useErrorText();
  const money = useMoney();
  const entities = trpc.org.entities.list.useQuery(undefined, { retry: false });
  const [entityId, setEntityId] = useState('');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [done, setDone] = useState<{ claims: number; total: string } | null>(null);
  const entity = entityId || entities.data?.[0]?.id || '';
  const start = from ?? (today ? `${today.slice(0, 7)}-01` : null);
  const end = to ?? today;
  const run = trpc.expenses.tally.export.useMutation({
    onSuccess: (r) => {
      if (r.status === 'unmapped') {
        setMissing(r.missing);
        setDone(null);
        return;
      }
      setMissing([]);
      setDone({ claims: r.claims, total: r.totalPaise });
      saveText(r.xml, r.fileName, 'application/xml');
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Card padding="md" data-testid="tally-panel">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <Field label={t('entity')}>
          <Select
            aria-label={t('entity')}
            options={(entities.data ?? []).map((e) => ({
              value: e.id,
              label: e.tradeName || e.legalName,
            }))}
            {...(entity ? { value: entity } : {})}
            onValueChange={setEntityId}
          />
        </Field>
        <Field label={t('from')}>
          <DatePicker
            clearable={false}
            aria-label={t('from')}
            value={start}
            today={today}
            onValueChange={setFrom}
          />
        </Field>
        <Field label={t('to')}>
          <DatePicker
            clearable={false}
            aria-label={t('to')}
            value={end}
            today={today}
            onValueChange={setTo}
          />
        </Field>
      </div>
      {missing.length > 0 && (
        <div className="mt-4">
          <Banner tone="warning" title={t('unmappedTitle')}>
            {t('unmappedText', { keys: missing.join(', ') })}{' '}
            <Link href="/staff/expenses/settings" className="underline">
              {t('openSettings')}
            </Link>
          </Banner>
        </div>
      )}
      {done && (
        <p className="mt-4 text-callout" data-testid="tally-done">
          {t('done', { claims: done.claims, total: money(done.total) })}
        </p>
      )}
      <div className="mt-4">
        <Button
          variant="primary"
          leading={<Download />}
          loading={run.isPending}
          disabled={!entity || !start || !end}
          onClick={() =>
            start && end && run.mutate({ from: start, to: end, legalEntityId: entity })
          }
          data-testid="tally-export"
        >
          {t('export')}
        </Button>
      </div>
    </Card>
  );
}

/** The claims to pay as cards on a phone: each card holds its own controls (a table row on a phone is one tap target, so it cannot). */
function PhoneList({
  claims,
  selected,
  onSelect,
  onPay,
  onOriginals,
  onRoute,
  canOriginals,
}: {
  claims: ClaimSummary[];
  selected: string[];
  onSelect: (id: string, on: boolean) => void;
  onPay: () => void;
  onOriginals: (claim: ClaimSummary) => void;
  onRoute: (id: string, route: 'salary' | 'separate') => void;
  canOriginals: boolean;
}) {
  const t = useTranslations('expenses.payments');
  const money = useMoney();
  if (claims.length === 0) {
    return (
      <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {selected.length > 0 && (
        <Button variant="primary" onClick={onPay} data-testid="pay-selected">
          {t('paySelected', { count: selected.length })}
        </Button>
      )}
      <ul className="flex flex-col gap-3" aria-label={t('tabReady')}>
        {claims.map((r) => (
          <li key={r.id}>
            <Card padding="md" data-testid="pay-row" data-id={r.id}>
              <div className="flex items-start justify-between gap-3">
                <Checkbox
                  aria-label={r.personName}
                  checked={selected.includes(r.id)}
                  onCheckedChange={(v) => onSelect(r.id, v === true)}
                />
                <Link
                  href={`/staff/expenses/claims/${r.id}`}
                  className="flex min-w-0 flex-1 flex-col rounded-control outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
                >
                  <span className="text-callout">{r.personName}</span>
                  <span className="text-caption text-text-2">{r.serial}</span>
                </Link>
                <span className="num shrink-0 text-callout">{money(r.approvedPaise)}</span>
              </div>
              <p className="mt-2 text-caption text-text-2">
                {t('taxable')}: <span className="num">{money(r.taxablePaise)}</span>
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {!r.originalsRequired ? (
                  <span className="text-caption text-text-2">{t('originalsNotNeeded')}</span>
                ) : r.originalsReceived ? (
                  <Badge tone="positive" icon={false}>
                    {t('originalsIn')}
                  </Badge>
                ) : canOriginals ? (
                  <Button size="sm" onClick={() => onOriginals(r)} data-testid="mark-originals">
                    {t('markOriginals')}
                  </Button>
                ) : (
                  <Badge tone="warning" icon={false}>
                    {t('originalsWaiting')}
                  </Badge>
                )}
              </div>
              <div className="mt-3">
                <Select
                  aria-label={t('routeFor', { name: r.personName })}
                  placeholder={t('chooseRoute')}
                  options={[
                    { value: 'separate', label: t('routeSeparate') },
                    { value: 'salary', label: t('routeSalary') },
                  ]}
                  {...(r.route ? { value: r.route } : {})}
                  onValueChange={(v) => onRoute(r.id, v as 'salary' | 'separate')}
                />
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
