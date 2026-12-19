'use client';

import {
  AnimatePresence,
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  CountUp,
  Page,
  PageHeader,
  Skeleton,
  TabPanel,
  Tabs,
  Tag,
  cn,
  formatMoney,
  m,
  usePreset,
} from '@solarhr/ui';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { useCallback, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  useDayLabel,
  useErrorText,
  useMoney,
  useMonthLabel,
  useRunTitle,
  usePeriodLabel,
  type Sheet,
  type SheetLine,
} from './hooks';
import { LoadError } from '../load-error';
import { PayrollSectionNav } from './section-nav';

const TABS = ['lines', 'tax', 'notes'] as const;
type Tab = (typeof TABS)[number];

/**
 * One person's calculation, readable back to them: net pay as the hero, the days it was worked out on,
 * every line with how it was worked out (the engine's own steps), the tax sheet and where each figure came from.
 */
export function SheetPage({ runId, personId }: { runId: string; personId: string }) {
  const t = useTranslations('payrollRun.sheet');
  const errorText = useErrorText();
  const run = trpc.payrollRun.runs.get.useQuery({ runId }, { retry: false });
  const sheet = trpc.payrollRun.runs.sheet.useQuery({ runId, personId }, { retry: false });
  const title = useRunTitle();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const wanted = params.get('tab') as Tab | null;
  const data = sheet.data;
  const tab: Tab =
    wanted && TABS.includes(wanted) && (wanted !== 'tax' || data?.tax) ? wanted : 'lines';
  const choose = useCallback(
    (value: string) =>
      router.replace(value === 'lines' ? pathname : `${pathname}?tab=${value}`, { scroll: false }),
    [router, pathname],
  );
  return (
    <Page>
      <PageHeader
        back={{ href: `/staff/payroll/runs/${runId}?tab=people`, label: t('back') }}
        title={data?.personName ?? t('back')}
        subtitle={run.data ? title(run.data) : undefined}
        leading={data ? <Avatar name={data.personName} size="lg" decorative /> : undefined}
        meta={
          data ? (
            <>
              {data.employeeCode && <Tag>{data.employeeCode}</Tag>}
              {data.state === 'held' && <Badge tone="warning">{t('held')}</Badge>}
              {data.state === 'excluded' && <Badge tone="neutral">{t('excluded')}</Badge>}
            </>
          ) : undefined
        }
      />
      <PayrollSectionNav />
      {sheet.isLoading && <Skeleton className="h-96" rounded="card" />}
      {sheet.isError && <LoadError query={sheet} title={errorText(sheet.error)} />}
      {data && (
        <div className="flex flex-col gap-6" data-testid="sheet" data-person={data.personId}>
          <Hero sheet={data} />
          {data.afterExit && <AfterExitNote sheet={data} />}
          <Issues sheet={data} />
          {data.time && <Days sheet={data} />}
          <Tabs
            aria-label={t('tabs.label')}
            items={TABS.filter((x) => x !== 'tax' || data.tax).map((value) => ({
              value,
              label: t(`tabs.${value}`),
            }))}
            value={tab}
            onValueChange={choose}
          >
            <TabPanel value="lines" className="pt-6">
              <Lines sheet={data} />
            </TabPanel>
            {data.tax && (
              <TabPanel value="tax" className="pt-6">
                <TaxSheet sheet={data} />
              </TabPanel>
            )}
            <TabPanel value="notes" className="pt-6">
              <Notes sheet={data} />
            </TabPanel>
          </Tabs>
        </div>
      )}
    </Page>
  );
}

/** WP-39: a payment after exit has no days: say when the person left and why there are none. */
function AfterExitNote({ sheet }: { sheet: Sheet }) {
  const t = useTranslations('payrollRun.sheet.afterExit');
  const day = useDayLabel();
  if (!sheet.afterExit) return null;
  return (
    <div data-testid="after-exit">
      <Banner tone="info" title={t('title')}>
        <p>{t('text', { date: day(sheet.afterExit.exitDate) })}</p>
        {!sheet.afterExit.panOnRecord && <p>{t('noPan')}</p>}
      </Banner>
    </div>
  );
}

function Hero({ sheet }: { sheet: Sheet }) {
  const t = useTranslations('payrollRun.sheet');
  const money = useMoney();
  const held = sheet.state === 'held';
  const format = (n: number | bigint) => formatMoney(n);
  return (
    <section
      className="grid gap-4 rounded-hero border border-border bg-surface p-6 shadow-card md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] md:p-8"
      aria-label={t('heroLabel')}
      data-testid="hero"
    >
      <div className="flex flex-col justify-center">
        <p className="text-callout font-medium text-text-2">
          {held ? t('heroHeld') : t('heroLabel')}
        </p>
        <p className="mt-1 text-display" data-testid="net-pay">
          <CountUp value={BigInt(sheet.totals.net)} format={format} />
        </p>
        {held && <p className="mt-2 text-callout text-text-2">{t('heroNotPaid')}</p>}
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
        {(
          [
            ['gross', sheet.totals.gross],
            ['deductions', sheet.totals.deductions],
            ['employer', sheet.totals.employerContributions],
            ['cost', sheet.totals.employerCost],
          ] as const
        ).map(([key, value]) => (
          <div key={key}>
            <dt className="text-caption text-text-2">{t(`summary.${key}`)}</dt>
            <dd className="num text-headline">{money(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Issues({ sheet }: { sheet: Sheet }) {
  const t = useTranslations('payrollRun.sheet.issues');
  if (sheet.issues.length === 0) return null;
  const blocking = sheet.issues.filter((i) => i.severity === 'blocking');
  const warnings = sheet.issues.filter((i) => i.severity === 'warning');
  return (
    <div className="flex flex-col gap-3" data-testid="issues">
      {blocking.length > 0 && (
        <Banner tone="negative" title={t('blocking')}>
          <ul className="list-disc pl-5">
            {blocking.map((i) => (
              <li key={i.code}>{i.words}</li>
            ))}
          </ul>
        </Banner>
      )}
      {warnings.length > 0 && (
        <Banner tone="warning" title={t('warning')}>
          <ul className="list-disc pl-5">
            {warnings.map((i) => (
              <li key={i.code}>{i.words}</li>
            ))}
          </ul>
        </Banner>
      )}
    </div>
  );
}

function Days({ sheet }: { sheet: Sheet }) {
  const t = useTranslations('payrollRun.sheet.days');
  const label = usePeriodLabel();
  const time = sheet.time!;
  const att = sheet.attendance;
  const tiles = [
    ['employed', time.employedDays],
    ['payable', time.payableDays],
    ['lop', time.lopDays],
    ['basis', time.basisDays],
  ] as const;
  return (
    <section aria-label={t('label')} data-testid="days">
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map(([key, value]) => (
          <div
            key={key}
            className="rounded-card bg-surface-2 px-4 py-3"
            data-testid={`days-${key}`}
          >
            <dt className="text-caption text-text-2">{t(key)}</dt>
            <dd className="num text-title-2">{value}</dd>
          </div>
        ))}
      </dl>
      {att?.from && att.to && (
        <p className="mt-2 text-callout text-text-2">
          {t('attendance')}: {label(att.from, att.to)}
          {att.overtimeMinutes > 0
            ? ` · ${t('overtime')}: ${Math.floor(att.overtimeMinutes / 60)}:${String(att.overtimeMinutes % 60).padStart(2, '0')}`
            : ''}
        </p>
      )}
      <p className="text-callout text-text-2">{t('afterCutoff')}</p>
    </section>
  );
}

function Lines({ sheet }: { sheet: Sheet }) {
  const t = useTranslations('payrollRun.sheet');
  const money = useMoney();
  return (
    <div className="flex flex-col gap-6" data-testid="lines">
      {sheet.sections.map((section) => (
        <section
          key={section.section}
          aria-labelledby={`sec-${section.section}`}
          data-testid="section"
          data-section={section.section}
        >
          <h2 id={`sec-${section.section}`} className="mb-2 text-headline">
            {t(`section.${section.section}` as never)}
          </h2>
          <ul className="divide-y divide-border rounded-card border border-border bg-surface shadow-card">
            {section.lines.map((line) => (
              <LineRow key={line.code} line={line} />
            ))}
          </ul>
        </section>
      ))}
      {sheet.carryForwards.length > 0 && (
        <Banner tone="info" title={t('carry.title')}>
          <ul className="list-disc pl-5">
            {sheet.carryForwards.map((c) => (
              <li key={c.code}>
                {t('carry.text', { type: c.type, amount: money(c.amount) })}{' '}
                {t(`carry.reason.${c.reason}` as never)}
              </li>
            ))}
          </ul>
        </Banner>
      )}
    </div>
  );
}

function LineRow({ line }: { line: SheetLine }) {
  const t = useTranslations('payrollRun.sheet.line');
  const money = useMoney();
  const month = useMonthLabel();
  const smooth = usePreset('smooth');
  const [open, setOpen] = useState(false);
  const hasSteps = line.explain.some((b) => b.steps.length > 0);
  const detail = line.sentence || hasSteps;
  const tx = t as unknown as (key: string, values?: Record<string, string>) => string;
  const tr = useTranslations('payrollRun.sheet.tax');
  const params = line.sentence?.params ?? {};
  const sentence = line.sentence
    ? tx(
        `sentence.${line.sentence.key}`,
        line.sentence.key === 'pf'
          ? { wage: money(params.wage ?? '0') }
          : line.sentence.key === 'tds'
            ? { regime: params.regime === 'old' ? tr('regimeOld') : tr('regimeNew') }
            : params,
      )
    : null;
  void month;
  const negative = BigInt(line.amount) < 0n;
  return (
    <li data-testid="line" data-code={line.code}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
        <span className="min-w-0 basis-full sm:basis-0 sm:flex-1">
          <span className="block text-body">{line.label}</span>
          {line.requested && line.requested !== line.amount && (
            <span className="block text-caption text-text-2">
              {t('was', { amount: money(line.requested), paid: money(line.amount) })}
            </span>
          )}
        </span>
        <span className={cn('num text-body font-medium', negative && 'text-text-2')}>
          {money(line.amount)}
        </span>
        {detail && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            leading={open ? <ChevronUp /> : <ChevronDown />}
            onClick={() => setOpen((v) => !v)}
            className="ml-auto sm:ml-0"
            data-testid="line-toggle"
          >
            {open ? t('hide') : t('show')}
          </Button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <m.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={smooth}
            className="border-t border-border bg-surface-2 px-4 py-3"
            data-testid="line-detail"
          >
            {sentence && <p className="mb-2 text-callout">{sentence}</p>}
            {line.explain.map((block, i) => (
              <div key={i} className="mb-2 last:mb-0">
                <p className="text-caption font-medium text-text-2">{block.title}</p>
                <ol className="mt-1 font-mono text-caption">
                  {block.steps.map((step, j) => (
                    <li
                      key={j}
                      style={{ paddingLeft: `${Math.min(step.depth, 6) * 12}px` }}
                      className="text-text-2"
                    >
                      <span className="text-text">{step.text}</span> ={' '}
                      <span className="num text-text">{step.value}</span>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </m.div>
        )}
      </AnimatePresence>
    </li>
  );
}

function TaxSheet({ sheet }: { sheet: Sheet }) {
  const t = useTranslations('payrollRun.sheet.tax');
  const money = useMoney();
  const tax = sheet.tax!;
  const regimeWord = (r: string) => (r === 'old' ? t('regimeOld') : t('regimeNew'));
  const lower = tax.comparison.lower;
  return (
    <div className="flex flex-col gap-6" data-testid="tax-sheet">
      <div>
        <h2 className="text-title-3">{t('title')}</h2>
        <p className="text-callout text-text-2">
          {t('intro', { law: tax.law, year: tax.taxYear, regime: regimeWord(tax.regime.applied) })}
        </p>
        <p className="mt-1 text-callout text-text-2" data-testid="regime-compare">
          {lower === 'equal'
            ? t('compareEqual', { new: money(tax.comparison.new) })
            : t('compare', {
                new: money(tax.comparison.new),
                old: money(tax.comparison.old),
                lower: t(`lower.${lower}` as never),
                difference: money(tax.comparison.difference),
              })}
        </p>
        {tax.proofsOnly && <p className="text-callout text-text-2">{t('proofsOnly')}</p>}
        {tax.regime.change === 'changed' && (
          <p className="text-callout text-text-2">{t('regimeChanged')}</p>
        )}
        {tax.regime.change === 'refused' && (
          <p className="text-callout text-text-2">{t('regimeRefused')}</p>
        )}
      </div>
      <section aria-labelledby="tds-heading">
        <h3 id="tds-heading" className="mb-2 text-headline">
          {t('tdsHeading')}
        </h3>
        <TaxLines lines={tax.tds.lines} />
        <p className="mt-2 text-callout">
          {t('thisMonth')}: <span className="num font-semibold">{money(tax.tds.amount)}</span>
        </p>
      </section>
      {tax.regimes
        .filter((r) => r.regime === tax.regime.applied)
        .map((r) => (
          <section key={r.regime} aria-labelledby={`reg-${r.regime}`}>
            <h3 id={`reg-${r.regime}`} className="mb-2 text-headline">
              {t('regimeLabel', { regime: regimeWord(r.regime) })}
            </h3>
            <TaxLines lines={r.lines} />
            <p className="mt-2 text-callout">
              {t('annual')}: <span className="num font-semibold">{money(r.annualTax)}</span>
            </p>
          </section>
        ))}
    </div>
  );
}

function TaxLines({
  lines,
}: {
  lines: { key: string; label: string; role: string; amount: string; reference?: string | null }[];
}) {
  const t = useTranslations('payrollRun.sheet.tax');
  const money = useMoney();
  return (
    <ul className="divide-y divide-border rounded-card border border-border bg-surface shadow-card">
      {lines.map((l) => (
        <li
          key={l.key}
          className="flex flex-wrap items-center gap-x-4 px-4 py-2"
          data-testid="tax-line"
          data-role={l.role}
        >
          <span className={cn('min-w-0 flex-1 text-body', l.role === 'total' && 'font-semibold')}>
            {l.label}
            {l.reference && (
              <span className="ml-2 text-caption text-text-2">
                {t('section', { section: l.reference })}
              </span>
            )}
          </span>
          <span className="num text-body">{money(l.amount)}</span>
        </li>
      ))}
    </ul>
  );
}

function Notes({ sheet }: { sheet: Sheet }) {
  const t = useTranslations('payrollRun.sheet.notes');
  const money = useMoney();
  const month = useMonthLabel();
  const day = useDayLabel();
  void day;
  const att = sheet.attendance;
  const dayText = (milli: number) =>
    milli % 1000 === 0 ? String(milli / 1000) : (milli / 1000).toString();
  const nothing =
    sheet.adjustments.length === 0 &&
    sheet.sources.length === 0 &&
    sheet.priced.length === 0 &&
    !att?.lateLop.length &&
    !att?.reversals.length &&
    !sheet.releasedNet;
  return (
    <div className="flex flex-col gap-6" data-testid="notes">
      {nothing && <p className="text-callout text-text-2">{t('none')}</p>}
      {sheet.adjustments.length > 0 && (
        <Card padding="md">
          <h3 className="text-headline">{t('adjustments')}</h3>
          <ul className="mt-2 flex flex-col gap-1">
            {sheet.adjustments.map((a, i) => (
              <li key={i} className="flex flex-wrap gap-x-3 text-callout">
                <span className="font-medium">{a.label}</span>
                <span className="num">{money(a.amount)}</span>
                <span className="text-text-2">{a.reason}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {sheet.sources.map((s) => (
        <Card key={s.key} padding="md" data-testid="source">
          <h3 className="text-headline">{s.label}</h3>
          <p className="text-caption text-text-2">{t('sources')}</p>
          <ul className="mt-2 flex flex-col gap-1">
            {s.items.map((item, i) => (
              <li key={i} className="flex flex-wrap gap-x-3 text-callout">
                <span className="font-medium">{item.label}</span>
                <span className="num">{money(item.amount)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ))}
      {sheet.priced.map((p) => (
        <Card key={p.code} padding="md">
          <h3 className="text-headline">{p.label}</h3>
          <p className="text-caption text-text-2">{t('priced')}</p>
          <ol className="mt-2 font-mono text-caption">
            {p.explain.map((line, i) => (
              <li key={i} className="whitespace-pre text-text-2">
                {line}
              </li>
            ))}
          </ol>
        </Card>
      ))}
      {(att?.lateLop.length ?? 0) > 0 && (
        <ul className="flex flex-col gap-1 text-callout">
          {att!.lateLop.map((l) => (
            <li key={l.payPeriodFrom}>
              {t('lateLop', { period: month(l.payPeriodFrom, true), days: dayText(l.milli) })}
            </li>
          ))}
        </ul>
      )}
      {(att?.reversals.length ?? 0) > 0 && (
        <ul className="flex flex-col gap-1 text-callout">
          {att!.reversals.map((l) => (
            <li key={l.payPeriodFrom}>
              {t('reversal', { period: month(l.payPeriodFrom, true), days: dayText(l.milli) })}
            </li>
          ))}
        </ul>
      )}
      {sheet.releasedNet && (
        <p className="text-callout">{t('release', { amount: money(sheet.releasedNet) })}</p>
      )}
      <p className="text-caption text-text-2">
        {t('ruleCount', { count: sheet.versionIds.length })}
      </p>
    </div>
  );
}
