'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DataTable,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  Stepper,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { Download, FileCheck2, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { ChallanPanel } from './challan-panel';
import {
  STATE_NAMES,
  STATUS_TONE,
  saveLink,
  useDayLabel,
  useErrorText,
  useMonthLabel,
  useMoney,
  useStatutoryAccess,
  type FilingView,
} from './hooks';
import { LoadError } from '../load-error';
import { ComplianceNav } from './section-nav';

type Member = FilingView['members'][number];
const helper = createDataTableColumns<Member>();
const byPaise = (a: string, b: string) =>
  BigInt(a) === BigInt(b) ? 0 : BigInt(a) < BigInt(b) ? -1 : 1;

/** Which totals of the return each kind of filing shows, in order. `members` is a count; the rest are paise. */
const TOTAL_KEYS: Record<string, readonly string[]> = {
  pf: [
    'members',
    'epfWages',
    'epsWages',
    'edliWages',
    'pfEmployee',
    'pfVoluntary',
    'pfEmployerEpf',
    'pfEps',
    'pfEdli',
    'pfAdminCharges',
  ],
  esi: ['members', 'esiWages', 'esiEmployee', 'esiEmployer'],
  pt: ['members', 'grossWages', 'pt'],
  lwf: ['members', 'lwfEmployee', 'lwfEmployer'],
};

/** The amount columns of the members table, per kind: header key, member amount or wage key. */
const MEMBER_COLUMNS: Record<
  string,
  readonly { id: string; from: 'amounts' | 'wages'; key: string }[]
> = {
  pf: [
    { id: 'epfWages', from: 'wages', key: 'epf' },
    { id: 'employee', from: 'amounts', key: 'pfEmployee' },
    { id: 'employer', from: 'amounts', key: 'pfEmployerEpf' },
  ],
  esi: [
    { id: 'wages', from: 'wages', key: 'esi' },
    { id: 'employee', from: 'amounts', key: 'esiEmployee' },
    { id: 'employer', from: 'amounts', key: 'esiEmployer' },
  ],
  pt: [
    { id: 'wages', from: 'wages', key: 'gross' },
    { id: 'amount', from: 'amounts', key: 'pt' },
  ],
  lwf: [
    { id: 'employee', from: 'amounts', key: 'lwfEmployee' },
    { id: 'employer', from: 'amounts', key: 'lwfEmployer' },
  ],
};

/** A filing: members and amounts with the payroll comparison, problems, the return file, the challan and its confirmation trail. */
export function FilingPage({ obligationId }: { obligationId: string }) {
  const t = useTranslations('statutory.filing');
  const tk = useTranslations('statutory');
  const errorText = useErrorText();
  const day = useDayLabel();
  const month = useMonthLabel();
  const filing = trpc.statutory.filing.get.useQuery({ obligationId }, { retry: false });
  const data = filing.data;
  const [step, setStep] = useState<number | null>(null);
  const gathered = useGathered(obligationId, data ?? ({ source: 'none' } as FilingView));
  useEffect(() => {
    if (data && step === null)
      setStep(data.status === 'open' ? 0 : data.status === 'prepared' ? 2 : 3);
  }, [data, step]);
  if (filing.isLoading) {
    return (
      <Page>
        <Skeleton className="h-96" rounded="card" />
      </Page>
    );
  }
  if (filing.isLoadingError || !data) {
    return (
      <Page>
        <PageHeader
          title={t('title', { kind: '', month: '' })}
          back={{ href: '/staff/compliance', label: t('back') }}
        />
        <LoadError query={filing} title={filing.error ? errorText(filing.error) : t('loadError')} />
      </Page>
    );
  }
  const tds =
    data.kind !== 'pf' && data.kind !== 'esi' && data.kind !== 'pt' && data.kind !== 'lwf';
  const title = t('title', {
    kind: `${tk(`kinds.${data.kind}` as never)}${data.stateCode ? ` · ${STATE_NAMES[data.stateCode] ?? data.stateCode}` : ''}`,
    month: month(data.periodFrom),
  });
  const steps = ['members', 'check', 'file', 'challan'] as const;
  return (
    <Page>
      <PageHeader
        back={{ href: '/staff/compliance', label: t('back') }}
        title={title}
        subtitle={t('subtitle', {
          entity: data.entityName,
          date: data.dueDate ? day(data.dueDate) : '',
        })}
        actions={
          <Badge
            tone={
              STATUS_TONE[
                data.status === 'paid' ? 'paid' : data.status === 'filed' ? 'filed' : 'upcoming'
              ]
            }
          >
            {tk(`filingStatus.${data.status}`)}
          </Badge>
        }
        tabs={<ComplianceNav inHeader />}
      />
      {/* A refresh that failed leaves the filing on screen with the error above it. */}
      {filing.isError && (
        <div className="mb-6">
          <LoadError query={filing} title={errorText(filing.error)} />
        </div>
      )}
      {tds ? (
        <ChallanPanel
          obligationId={obligationId}
          today={data.today}
          dueAmount={null}
          filingStatus="open"
          proofOnly
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="flex min-w-0 flex-col gap-6">
            <Stepper
              label={t('stepsLabel')}
              current={step ?? 0}
              onStepClick={(i) => setStep(i)}
              steps={steps.map((s) => ({ id: s, label: t(`steps.${s}`) }))}
            />
            {step === 0 && <MembersStep gathered={gathered} onNext={() => setStep(1)} />}
            {step === 1 && (
              <CheckStep
                obligationId={obligationId}
                data={data}
                gathered={gathered}
                onPrepared={() => {
                  gathered.setGather(false);
                  setStep(2);
                }}
                onBack={() => setStep(0)}
              />
            )}
            {step === 2 && (
              <FileStep
                obligationId={obligationId}
                data={data}
                onNext={() => setStep(3)}
                onBack={() => setStep(1)}
              />
            )}
            {step === 3 && (
              <Card padding="md">
                <ChallanPanel
                  obligationId={obligationId}
                  today={data.today}
                  dueAmount={data.dueAmount}
                  filingStatus={data.status}
                  proofOnly={false}
                />
                <div className="mt-4">
                  <Button onClick={() => setStep(2)}>{t('previous')}</Button>
                </div>
              </Card>
            )}
          </div>
          <Summary data={gathered.view ?? data} />
        </div>
      )}
    </Page>
  );
}

function Summary({ data }: { data: FilingView }) {
  const t = useTranslations('statutory.filing');
  const money = useMoney();
  const day = useDayLabel();
  return (
    <aside aria-label={t('summary')} data-testid="filing-summary">
      <Card padding="md">
        <h2 className="text-headline">{t('summary')}</h2>
        <dl className="mt-3 flex flex-col gap-3 text-callout">
          <div>
            <dt className="text-caption text-text-2">{t('dueAmount')}</dt>
            <dd className="num text-title-2" data-testid="due-amount">
              {data.dueAmount !== null ? money(data.dueAmount) : '–'}
            </dd>
          </div>
          <div>
            <dt className="text-caption text-text-2">{t('members')}</dt>
            <dd data-testid="member-count">{data.members.length}</dd>
          </div>
          {data.registration && (
            <div>
              <dt className="text-caption text-text-2">
                {t('registration', { number: '' }).trim()}
              </dt>
              <dd>{data.registration.number}</dd>
            </div>
          )}
          {data.preparedBy && (
            <div>
              <dd>
                {t('preparedBy', { name: data.preparedBy })}
                {data.preparedOn ? ` ${t('preparedOn', { date: day(data.preparedOn) })}` : ''}
              </dd>
            </div>
          )}
        </dl>
      </Card>
    </aside>
  );
}

// ---------------------------------------------------------------------------------------------

/** The members as gathered now (once asked for) or as stored; the gathering is shared by the steps. */
function useGathered(obligationId: string, stored: FilingView) {
  const access = useStatutoryAccess();
  const [gather, setGather] = useState(false);
  const preview = trpc.statutory.filing.preview.useQuery(
    { obligationId },
    {
      enabled: gather && access.prepare,
      retry: false,
      staleTime: 0,
      gcTime: 0,
      refetchOnWindowFocus: false,
    },
  );
  const view: FilingView | null =
    gather && preview.data ? preview.data : stored.source === 'stored' ? stored : null;
  return { gather, setGather, preview, view, access };
}
type Gathered = ReturnType<typeof useGathered>;

function MembersStep({ gathered, onNext }: { gathered: Gathered; onNext: () => void }) {
  const t = useTranslations('statutory.filing');
  const errorText = useErrorText();
  const day = useDayLabel();
  const { gather, setGather, preview, view, access } = gathered;
  return (
    <div className="flex flex-col gap-4" data-testid="step-members">
      <p className="text-callout text-text-2">{t('stepHint.members')}</p>
      {access.prepare && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            leading={<RefreshCw />}
            loading={preview.isFetching}
            onClick={() => (gather ? void preview.refetch() : setGather(true))}
            data-testid="gather"
          >
            {view ? t('gatherAgain') : t('gather')}
          </Button>
        </div>
      )}
      {preview.isError && <LoadError query={preview} title={errorText(preview.error)} />}
      {preview.isFetching && !preview.data && <Skeleton className="h-48" rounded="card" />}
      {view?.noRuns && <Banner tone="warning" title={t('noRuns')} />}
      {!view && !preview.isFetching && (
        <EmptyState compact illustration="documents" title={t('needsPrepare')} />
      )}
      {view && !view.noRuns && (
        <>
          <p className="text-caption text-text-2" data-testid="source">
            {view.source === 'stored' ? t('stored') : t('live')}
          </p>
          <ul className="flex flex-wrap gap-2" data-testid="runs">
            {view.runs.map((r) => (
              <li key={r.runId}>
                <Badge tone="neutral" icon={false}>
                  {t('runLine', {
                    kind: t(`runKind.${r.kind as 'regular'}`),
                    date: day(r.payDate),
                  })}
                </Badge>
              </li>
            ))}
          </ul>
          <Totals view={view} />
          <MembersTable view={view} />
          <Arrears view={view} />
        </>
      )}
      <div>
        <Button variant="primary" onClick={onNext} data-testid="members-next">
          {t('next')}
        </Button>
      </div>
    </div>
  );
}

function Totals({ view }: { view: FilingView }) {
  const t = useTranslations('statutory.filing');
  const money = useMoney();
  const keys = (TOTAL_KEYS[view.kind] ?? []).filter(
    (k) =>
      k === 'members' ||
      k === 'pfAdminCharges' ||
      (view.totals && view.totals[k] !== '0') ||
      k === 'pfEmployee' ||
      k === 'esiEmployee' ||
      k === 'pt',
  );
  if (!view.totals) return null;
  return (
    <Card padding="md" data-testid="totals">
      <h2 className="text-headline">{t('totalsTitle')}</h2>
      <dl className="mt-3 grid gap-x-8 gap-y-3 text-callout sm:grid-cols-2 lg:grid-cols-3">
        {keys.map((k) => (
          <div key={k}>
            <dt className="text-caption text-text-2">{t(`totals.${k}` as never)}</dt>
            <dd className="num text-headline" data-testid={`total-${k}`}>
              {k === 'members' ? view.totals![k] : money(view.totals![k])}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function MembersTable({ view }: { view: FilingView }) {
  const t = useTranslations('statutory.filing');
  const money = useMoney();
  const columns = useMemo(() => {
    const extra = (MEMBER_COLUMNS[view.kind] ?? []).map((c) => {
      const get = (m: Member) => (c.from === 'amounts' ? m.amounts[c.key] : m.wages[c.key]) ?? '0';
      const label = t(`membersTable.${c.id === 'epfWages' ? 'wages' : c.id}` as never);
      return helper.accessor((m) => get(m), {
        id: c.id,
        header: label,
        cell: (cell) => <span className="num">{money(cell.getValue())}</span>,
        sortFn: (a: { original: Member }, b: { original: Member }) =>
          byPaise(get(a.original), get(b.original)),
        meta: { label, align: 'right' as const, exportValue: (r: unknown) => get(r as Member) },
      });
    });
    return [
      helper.accessor('name', {
        header: t('membersTable.person'),
        meta: { label: t('membersTable.person'), primary: true },
      }),
      helper.accessor((m) => m.employeeCode ?? '', {
        id: 'code',
        header: t('membersTable.code'),
        meta: { label: t('membersTable.code') },
      }),
      ...extra,
    ];
  }, [view.kind, money, t]);
  return (
    <div data-testid="members-table">
      <DataTable
        label={t('members')}
        data={view.members}
        columns={columns}
        getRowId={(m) => m.personId}
        selectable={false}
        empty={t('needsPrepare')}
        renderMobileRow={(m) => (
          <div className="flex flex-col gap-2 py-1" data-testid="member-card">
            <div>
              <p className="text-body font-medium">{m.name}</p>
              {m.employeeCode && <p className="text-caption text-text-2">{m.employeeCode}</p>}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-callout">
              {(MEMBER_COLUMNS[view.kind] ?? []).map((c) => (
                <div key={c.id}>
                  <dt className="text-caption text-text-2">
                    {t(`membersTable.${c.id === 'epfWages' ? 'wages' : c.id}` as never)}
                  </dt>
                  <dd className="num">
                    {money((c.from === 'amounts' ? m.amounts[c.key] : m.wages[c.key]) ?? '0')}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      />
    </div>
  );
}

function Arrears({ view }: { view: FilingView }) {
  const t = useTranslations('statutory.filing');
  const money = useMoney();
  const month = useMonthLabel();
  if (view.arrears.length === 0) return null;
  return (
    <Card padding="md" data-testid="arrears">
      <h2 className="text-headline">{t('arrearsTitle')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('arrearsText')}</p>
      <ul className="mt-3 flex flex-col gap-1 text-callout">
        {view.arrears.map((a, i) => (
          <li
            key={`${a.personId}:${a.code}:${a.forPeriod}:${i}`}
            className="flex flex-wrap justify-between gap-2"
          >
            <span>
              {a.name} · {t('arrearsFor', { month: month(a.forPeriod) })} ·{' '}
              {t(`codes.${a.code.replace('.', '_')}` as never)}
            </span>
            <span className="num">{money(a.amount)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------

function CheckStep({
  obligationId,
  data,
  gathered,
  onPrepared,
  onBack,
}: {
  obligationId: string;
  data: FilingView;
  gathered: Gathered;
  onPrepared: () => void;
  onBack: () => void;
}) {
  const t = useTranslations('statutory.filing');
  const say = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  const errorText = useErrorText();
  const money = useMoney();
  const utils = trpc.useUtils();
  const { gather, setGather, preview, view: shown, access } = gathered;
  const [refused, setRefused] = useState<FilingView | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const view = refused ?? shown;
  const prepare = trpc.statutory.filing.prepare.useMutation({
    onSuccess: (result) => {
      if (result.ok) {
        toast({ title: t('prepared'), tone: 'positive' });
        setRefused(null);
        setRefusal(null);
        void utils.statutory.filing.get.invalidate({ obligationId });
        onPrepared();
      } else if (result.reason === 'no_runs') setRefusal(t('refusedNoRuns'));
      else {
        setRefused(result.view);
        setRefusal(result.reason === 'blocked' ? t('refusedBlocked') : t('refusedMismatch'));
      }
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const failed = view?.checks.filter((c) => !c.ok) ?? [];
  const blocking = view?.problems.filter((p) => p.blocking) ?? [];
  return (
    <div className="flex flex-col gap-4" data-testid="step-check">
      <p className="text-callout text-text-2">{t('stepHint.check')}</p>
      {!view && access.prepare && (
        <div>
          <Button
            leading={<RefreshCw />}
            loading={preview.isFetching}
            onClick={() => setGather(true)}
            data-testid="gather-check"
          >
            {t('gather')}
          </Button>
        </div>
      )}
      {gather && preview.isFetching && !view && <Skeleton className="h-48" rounded="card" />}
      {preview.isError && <LoadError query={preview} title={errorText(preview.error)} />}
      {refusal && <Banner tone="negative" title={refusal} data-testid="refusal" />}
      {view && (
        <>
          <Card padding="md" data-testid="problems">
            <h2 className="text-headline">{t('problemsTitle')}</h2>
            {view.problems.length === 0 ? (
              <p className="mt-2 text-callout text-positive-ink" data-testid="no-problems">
                {t('noProblems')}
              </p>
            ) : (
              <ul className="mt-2 flex flex-col gap-2 text-callout">
                {view.problems.map((p, i) => (
                  <li key={`${p.code}:${p.personId}:${i}`} data-testid="problem" data-code={p.code}>
                    {say(`problems.${p.code}`, { name: p.name ?? '', detail: p.detail ?? '' })}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card padding="md" data-testid="comparison">
            <h2 className="text-headline">{t('comparisonTitle')}</h2>
            <p className="mt-1 text-callout text-text-2">{t('comparisonText')}</p>
            <div className="mt-3" data-testid="comparison-table">
              <div
                aria-hidden="true"
                className="hidden grid-cols-[minmax(0,1fr)_9rem_9rem_11rem] gap-x-4 px-1 pb-2 text-caption text-text-2 md:grid"
              >
                <span />
                <span className="text-right">{t('colFiling')}</span>
                <span className="text-right">{t('colPayroll')}</span>
                <span>{t('colResult')}</span>
              </div>
              <ul className="flex flex-col">
                {view.checks.map((c, i) => (
                  <li
                    key={`${c.key}:${c.code}:${i}`}
                    className="grid grid-cols-2 items-center gap-x-4 gap-y-1 border-t border-border px-1 py-2 text-callout md:grid-cols-[minmax(0,1fr)_9rem_9rem_11rem]"
                    data-testid="check-row"
                    data-ok={c.ok}
                  >
                    <span className="col-span-2 md:col-span-1">
                      {c.key === 'code_total'
                        ? t(`codes.${(c.code ?? '').replace('.', '_')}` as never)
                        : say(`comparison.${c.key}`, { code: c.code ?? '' })}
                    </span>
                    <span className="num md:text-right">
                      <span className="text-caption text-text-2 md:hidden">{t('colFiling')} </span>
                      {money(c.filing)}
                    </span>
                    <span className="num md:text-right">
                      <span className="text-caption text-text-2 md:hidden">{t('colPayroll')} </span>
                      {money(c.payroll)}
                    </span>
                    <span className="col-span-2 md:col-span-1">
                      {c.skipped ? (
                        <span className="text-text-2">{t('notCompared')}</span>
                      ) : c.ok ? (
                        <Badge tone="positive">{t('matches')}</Badge>
                      ) : (
                        <Badge tone="negative">
                          {t('differs', {
                            amount: money((BigInt(c.payroll) - BigInt(c.filing)).toString()),
                          })}
                        </Badge>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </Card>
          {failed.length > 0 && (
            <Banner tone="negative" title={t('mismatchTitle')}>
              {t('mismatchText')}
            </Banner>
          )}
        </>
      )}
      <p className="text-caption text-text-2">{t('reprepareNote')}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={onBack}>{t('previous')}</Button>
        {access.prepare && data.status !== 'filed' && data.status !== 'paid' && (
          <Button
            variant="primary"
            leading={<FileCheck2 />}
            disabled={!view || !view.ready || blocking.length > 0 || failed.length > 0}
            loading={prepare.isPending}
            onClick={() => prepare.mutate({ obligationId })}
            data-testid="prepare"
          >
            {t('prepare')}
          </Button>
        )}
        {view && !view.ready && (blocking.length > 0 || failed.length > 0) && (
          <p className="self-center text-callout text-text-2">{t('blocked')}</p>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function FileStep({
  obligationId,
  data,
  onNext,
  onBack,
}: {
  obligationId: string;
  data: FilingView;
  onNext: () => void;
  onBack: () => void;
}) {
  const t = useTranslations('statutory.filing');
  const say = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  const tu = useTranslations('statutory.unverified');
  const errorText = useErrorText();
  const access = useStatutoryAccess();
  const day = useDayLabel();
  const utils = trpc.useUtils();
  const [problems, setProblems] = useState<
    { code: string; row: number | null; field: string | null }[] | null
  >(null);
  const [blocked, setBlocked] = useState<string[]>([]);
  const make = trpc.statutory.filing.generate.useMutation({
    onSuccess: (result) => {
      if (result.ok) {
        toast({ title: t('fileMade'), tone: 'positive' });
        setProblems(null);
        setBlocked([]);
        void utils.statutory.filing.get.invalidate({ obligationId });
      } else if (result.reason === 'not_prepared')
        toast({ title: t('fileNotPrepared'), tone: 'negative' });
      else if (result.reason === 'problems')
        setBlocked(
          result.problems.map((p) =>
            say(`problems.${p.code}`, { name: p.name ?? '', detail: p.detail ?? '' }),
          ),
        );
      else setProblems(result.problems);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const download = trpc.statutory.filing.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) =>
      toast({
        title: errorText(error) === '' ? t('downloadRefused') : errorText(error),
        tone: 'negative',
      }),
  });
  return (
    <div className="flex flex-col gap-4" data-testid="step-file">
      <p className="text-callout text-text-2">{t('stepHint.file')}</p>
      <Banner tone="warning" title={tu('title')}>
        {tu('text')}
      </Banner>
      <p className="text-callout text-text-2">{t('fileText')}</p>
      {access.generate && (
        <div>
          <Button
            variant="primary"
            leading={<FileCheck2 />}
            loading={make.isPending}
            disabled={data.status !== 'prepared'}
            onClick={() => make.mutate({ obligationId })}
            data-testid="make-file"
          >
            {t('makeFile')}
          </Button>
          {data.status === 'open' && (
            <p className="mt-2 text-callout text-text-2">{t('fileNotPrepared')}</p>
          )}
        </div>
      )}
      {blocked.length > 0 && (
        <Banner tone="negative" title={t('blocked')}>
          <ul className="list-disc pl-5">
            {blocked.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </Banner>
      )}
      {problems && (
        <Banner tone="negative" title={t('fileProblems')} data-testid="file-problems">
          <ul className="list-disc pl-5">
            {problems.map((p, i) => (
              <li key={i}>
                {say(`fileProblem.${p.code}`, { row: p.row ?? '', field: p.field ?? '' })}
              </li>
            ))}
          </ul>
        </Banner>
      )}
      <h2 className="text-headline">{t('files')}</h2>
      {data.files.length === 0 && <p className="text-callout text-text-2">{t('noFiles')}</p>}
      <ul className="flex flex-col gap-3" data-testid="files">
        {data.files.map((f) => (
          <Card key={f.id} as="li" padding="md" data-testid="file-row" data-status={f.status}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-60">
                <p className="text-headline">{f.fileName}</p>
                <p className="text-callout text-text-2">
                  {t('fileRow', { layout: f.layoutName, version: f.layoutVersion })}
                </p>
                <p className="text-callout text-text-2">
                  {t('fileMeta', { count: f.members, name: f.madeBy ?? '', date: day(f.madeOn) })}
                </p>
                <p className="num text-caption text-text-2">
                  {t('controlHash', { hash: f.controlHash.slice(0, 16) })}
                </p>
              </div>
              <Badge tone={f.verified ? 'positive' : 'warning'}>
                {f.verified ? t('verifiedLayout') : t('unverifiedLayout')}
              </Badge>
              {f.status === 'void' ? (
                <Badge tone="neutral">{t('void')}</Badge>
              ) : (
                access.download && (
                  <Button
                    leading={<Download />}
                    loading={download.isPending && download.variables?.fileId === f.id}
                    onClick={() => download.mutate({ fileId: f.id })}
                    data-testid="download-file"
                  >
                    {t('download')}
                  </Button>
                )
              )}
            </div>
          </Card>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button onClick={onBack}>{t('previous')}</Button>
        <Button variant="primary" onClick={onNext} data-testid="file-next">
          {t('next')}
        </Button>
      </div>
    </div>
  );
}
