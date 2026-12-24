'use client';

import { Card, CardHeader, StatTile, TileGrid, formatMoney } from '@solarhr/ui';
import { BarChart } from '@solarhr/ui/charts';
import { median } from '@solarhr/module-recruitment/client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { countUp, useFormats, type HiringReport } from './hooks';

/** Where a figure's rows are: the same screen with that figure chosen. */
export interface Picks {
  to: (pick: string) => string;
  chosen: string;
}

interface Props {
  report: HiringReport;
  picks: Picks;
}

/** Counts are whole numbers: the axis labels no fractions. */
const whole = (n: number) => (Number.isInteger(n) ? String(n) : '');

/** A number in a table: a way to the rows it counted (a zero has none). */
function Figure({
  picks,
  pick,
  label,
  empty,
  children,
}: {
  picks: Picks;
  pick: string;
  label: string;
  empty: boolean;
  children: ReactNode;
}) {
  if (empty) return <span className="num text-text-2">{children}</span>;
  return (
    <Link
      href={picks.to(pick)}
      scroll={false}
      aria-label={label}
      aria-current={picks.chosen === pick ? 'true' : undefined}
      className="num rounded-control px-1 font-medium text-accent-ink underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-accent-soft aria-[current]:bg-accent-soft"
    >
      {children}
    </Link>
  );
}

function Table({
  title,
  columns,
  rows,
  testId,
}: {
  title: string;
  columns: string[];
  rows: { key: string; name: string; cells: ReactNode[] }[];
  testId: string;
}) {
  return (
    <Card>
      <CardHeader title={title} />
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={title}>
        <table className="w-full text-left text-body" data-testid={testId}>
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr className="border-b border-border text-callout text-text-2">
              {columns.map((column, i) => (
                <th
                  key={column}
                  scope="col"
                  className={i === 0 ? 'py-2 pr-4 font-medium' : 'px-2 py-2 text-right font-medium'}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-border last:border-0">
                <th scope="row" className="py-2 pr-4 font-normal">
                  {row.name}
                </th>
                {row.cells.map((cell, i) => (
                  <td key={columns[i + 1]} className="px-2 py-2 text-right">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Headline({
  label,
  value,
  format,
  picks,
  pick,
  hint,
}: {
  label: string;
  value: number | bigint | null;
  format: (value: number | bigint) => string;
  picks: Picks;
  pick: string;
  hint?: string;
}) {
  const t = useTranslations('analytics');
  return (
    <StatTile
      label={label}
      value={value ?? 0}
      format={value === null ? () => t('none') : format}
      {...(hint ? { hint } : {})}
      href={picks.to(pick)}
      linkComponent={Link}
    />
  );
}

/** A median of days for a tile (whole units while counting), or none. */
const tileDays = (figure: number | null, write: (value: number) => string) =>
  figure === null
    ? { value: null, format: (v: number | bigint) => String(v) }
    : countUp(figure, 10, write);

export function TimeBreakdown({ report, picks }: Props) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const departments = [
    ...new Map(
      report.timeToFill.rows.map((r) => {
        const { departmentId, department } = report.requisitions[r.requisitionId]!;
        return [departmentId, department];
      }),
    ),
  ].sort((a, b) => a[1].localeCompare(b[1]));
  return (
    <>
      <TileGrid>
        <Headline
          label={t('time.toFill')}
          {...tileDays(report.timeToFill.medianDays, f.days)}
          picks={picks}
          pick="timeToFill"
        />
        <Headline
          label={t('time.toJoin')}
          {...tileDays(report.timeToJoin.medianDays, f.days)}
          picks={picks}
          pick="timeToJoin"
        />
      </TileGrid>
      {departments.length > 0 && (
        <Table
          title={t('time.byDepartment')}
          testId="table-time"
          columns={[t('time.department'), t('time.hires'), t('time.median')]}
          rows={departments.map(([id, name]) => {
            const rows = report.timeToFill.rows.filter(
              (r) => report.requisitions[r.requisitionId]!.departmentId === id,
            );
            const figure = (value: number, what: string) => (
              <Figure
                picks={picks}
                pick={`timeToFill:${id}`}
                label={t('conversion.open', { figure: what, stage: name, value })}
                empty={false}
              >
                {value}
              </Figure>
            );
            return {
              key: id,
              name,
              cells: [
                figure(rows.length, t('time.hires')),
                figure(median(rows.map((r) => r.days))!, t('time.median')),
              ],
            };
          })}
        />
      )}
    </>
  );
}

export function ConversionBreakdown({ report, picks }: Props) {
  const t = useTranslations('analytics');
  const f = useFormats();
  return (
    <>
      <Card>
        <BarChart
          title={t('conversion.chart')}
          data={report.conversion.map((s) => ({
            name: t(`stages.${s.kind}`),
            entered: s.entered.length,
          }))}
          x="name"
          series={[{ key: 'entered', label: t('conversion.entered') }]}
          format={whole}
          height={220}
        />
      </Card>
      <Table
        title={t('measures.conversion')}
        testId="table-conversion"
        columns={[
          t('conversion.stage'),
          t('conversion.entered'),
          t('conversion.advanced'),
          t('conversion.rate'),
          t('conversion.median'),
        ]}
        rows={report.conversion.map((s) => {
          const stage = t(`stages.${s.kind}`);
          const figure = (
            part: 'entered' | 'advanced' | 'measured',
            value: string | number,
            what: string,
            empty: boolean,
          ) => (
            <Figure
              picks={picks}
              pick={`stage:${s.kind}:${part}`}
              label={t('conversion.open', { figure: what, stage, value })}
              empty={empty}
            >
              {value}
            </Figure>
          );
          const last = s.kind === 'hired';
          return {
            key: s.kind,
            name: stage,
            cells: [
              figure('entered', s.entered.length, t('conversion.entered'), s.entered.length === 0),
              last
                ? null
                : figure(
                    'advanced',
                    s.advanced.length,
                    t('conversion.advanced'),
                    s.advanced.length === 0,
                  ),
              last || s.conversion === null
                ? null
                : figure('advanced', f.percent(s.conversion), t('conversion.rate'), false),
              last || s.medianDays === null
                ? null
                : figure('measured', f.days(s.medianDays), t('conversion.median'), false),
            ],
          };
        })}
      />
    </>
  );
}

export function SourceBreakdown({ report, picks }: Props) {
  const t = useTranslations('analytics');
  const f = useFormats();
  return (
    <>
      <Card>
        <BarChart
          title={t('sources.chart')}
          data={report.sources.map((s) => ({
            name: s.name,
            applications: s.applications.length,
            joiners: s.joiners.length,
          }))}
          x="name"
          series={[
            { key: 'applications', label: t('sources.applications') },
            { key: 'joiners', label: t('sources.joiners') },
          ]}
          format={whole}
          height={240}
        />
      </Card>
      <Table
        title={t('measures.sources')}
        testId="table-sources"
        columns={[
          t('sources.source'),
          t('sources.applications'),
          t('sources.interviews'),
          t('sources.offers'),
          t('sources.joiners'),
          t('sources.acceptance'),
        ]}
        rows={report.sources.map((s) => {
          const figure = (part: string, value: string | number, what: string, empty: boolean) => (
            <Figure
              picks={picks}
              pick={`source:${s.sourceId}:${part}`}
              label={t('sources.open', { figure: what, source: s.name, value })}
              empty={empty}
            >
              {value}
            </Figure>
          );
          const count = (part: 'applications' | 'interviews' | 'offers' | 'joiners') =>
            figure(part, s[part].length, t(`sources.${part}`), s[part].length === 0);
          const { rate } = s.acceptance;
          return {
            key: s.sourceId,
            name: s.name,
            cells: [
              count('applications'),
              count('interviews'),
              count('offers'),
              count('joiners'),
              rate === null
                ? null
                : figure('decided', f.percent(rate), t('sources.acceptance'), false),
            ],
          };
        })}
      />
    </>
  );
}

export function AcceptanceBreakdown({ report, picks }: Props) {
  const t = useTranslations('analytics');
  const f = useFormats();
  const { acceptance } = report;
  const decided =
    acceptance.accepted.length + acceptance.declined.length + acceptance.lapsed.length;
  const count = (v: number | bigint) => String(Math.round(Number(v)));
  return (
    <TileGrid>
      <Headline
        label={t('acceptance.rate')}
        {...(acceptance.rate === null
          ? { value: null, format: count }
          : countUp(acceptance.rate, 1000, f.percent))}
        picks={picks}
        pick="acceptance:decided"
      />
      <Headline
        label={t('acceptance.decided')}
        value={decided}
        format={count}
        picks={picks}
        pick="acceptance:decided"
      />
      {(['accepted', 'declined', 'lapsed', 'withdrawn'] as const).map((outcome) => (
        <Headline
          key={outcome}
          label={t(`outcomes.${outcome}`)}
          value={acceptance[outcome].length}
          format={count}
          picks={picks}
          pick={`acceptance:${outcome}`}
        />
      ))}
    </TileGrid>
  );
}

export function CostBreakdown({ report, picks }: Props) {
  const t = useTranslations('analytics');
  const { cost } = report;
  const money = (v: number | bigint) => formatMoney(BigInt(v));
  const count = (v: number | bigint) => String(Math.round(Number(v)));
  return (
    <>
      <TileGrid>
        <Headline
          label={t('cost.perHire')}
          value={cost.perHirePaise === null ? null : BigInt(cost.perHirePaise)}
          format={money}
          picks={picks}
          pick="cost"
        />
        <Headline
          label={t('cost.total')}
          value={BigInt(cost.totalPaise)}
          format={money}
          picks={picks}
          pick="cost"
        />
        <Headline
          label={t('cost.hires')}
          value={cost.rows.length}
          format={count}
          picks={picks}
          pick="cost"
        />
        <Headline
          label={t('cost.without')}
          value={cost.withoutCost}
          format={count}
          picks={picks}
          pick="cost:none"
        />
      </TileGrid>
      <Table
        title={t('cost.byKind')}
        testId="table-cost-kinds"
        columns={[t('cost.kind'), t('cost.amount')]}
        rows={cost.byKind.map((k) => {
          const name = t(`cost.kinds.${k.kind}` as never);
          const value = formatMoney(BigInt(k.totalPaise));
          return {
            key: k.kind,
            name,
            cells: [
              <Figure
                key="amount"
                picks={picks}
                pick={`cost:${k.kind}`}
                label={t('conversion.open', { figure: t('cost.amount'), stage: name, value })}
                empty={k.totalPaise === '0'}
              >
                {value}
              </Figure>,
            ],
          };
        })}
      />
    </>
  );
}
