'use client';

/**
 * Charts that follow the tokens. Separate entry (`@solarhr/ui/charts`) so recharts only loads on
 * pages that draw charts. Rules (dataviz method): categorical colours in fixed order (series-1…6),
 * one y-axis, 2 px lines, 4 px rounded bar ends on the baseline, a legend for ≥ 2 series, text in
 * text tokens, a hover tooltip, and a table view for every chart.
 */
import { m } from 'motion/react';
import { useId, useState, type ReactNode } from 'react';
import {
  Bar,
  BarChart as RBarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart as RLineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { cn } from '../lib/cn';
import { formatPercent } from '../lib/format';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';

export const seriesColor = (i: number) => `var(--sh-series-${(i % 6) + 1})`;

export interface Series {
  key: string;
  label: string;
}

interface ChartFrameProps {
  title: string;
  description?: string;
  /** Rows for the table view. */
  table: { columns: string[]; rows: (string | number)[][] };
  legend?: Series[];
  children: ReactNode;
  className?: string | undefined;
  height?: number;
  action?: ReactNode;
}

/** Figure wrapper: title, legend, chart, and a table view toggle. */
export function ChartFrame({
  title,
  description,
  table,
  legend,
  children,
  className,
  height = 240,
  action,
}: ChartFrameProps) {
  const t = useUiT();
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  const spring = usePreset('gentle');
  return (
    <figure aria-labelledby={`${id}-t`} className={cn('flex min-w-0 flex-col gap-3', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <figcaption id={`${id}-t`} className="text-headline">
            {title}
          </figcaption>
          {description && <p className="mt-0.5 text-callout text-text-2">{description}</p>}
        </div>
        <div className="flex items-center gap-2">
          {action}
          <button
            type="button"
            aria-pressed={asTable}
            onClick={() => setAsTable((v) => !v)}
            className="rounded-control px-2 py-1 text-callout text-accent-ink hover:bg-hover"
          >
            {asTable ? t('chart.showChart') : t('chart.showTable')}
          </button>
        </div>
      </div>
      {legend && legend.length > 1 && !asTable && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label={t('chart.legend')}>
          {legend.map((s, i) => (
            <li key={s.key} className="flex items-center gap-1.5 text-callout text-text-2">
              <span
                aria-hidden="true"
                className="h-0.5 w-3 rounded-full"
                style={{ background: seriesColor(i) }}
              />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      {asTable ? (
        <DataTableView table={table} />
      ) : (
        <m.div
          aria-hidden="true"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={spring}
          style={{ height }}
          className="min-w-0"
        >
          {children}
        </m.div>
      )}
      {!asTable && (
        <div className="sr-only">
          <DataTableView table={table} plain />
        </div>
      )}
    </figure>
  );
}

function DataTableView({ table, plain }: { table: ChartFrameProps['table']; plain?: boolean }) {
  return (
    <div className={cn('rounded-control border border-border', !plain && 'overflow-x-auto')}>
      <table className="w-full text-left text-callout">
        <thead className="bg-surface-2 text-text-2">
          <tr>
            {table.columns.map((c) => (
              <th key={c} scope="col" className="px-3 py-2 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i} className="border-t border-border">
              {r.map((v, j) => (
                <td key={j} className={cn('px-3 py-2', j > 0 && 'num text-right')}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const axisProps = {
  tick: { fill: 'var(--sh-text-2)', fontSize: 12 },
  tickLine: false,
  axisLine: false,
} as const;

function TooltipBox({
  active,
  payload,
  label,
  format,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string }[];
  label?: string | number;
  format: (n: number) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-control border border-border bg-surface px-3 py-2 text-callout shadow-popover">
      {label !== undefined && <p className="mb-1 font-medium text-text">{label}</p>}
      {payload.map((p, i) => (
        <p key={i} className="flex items-center gap-2 text-text-2">
          <span
            aria-hidden="true"
            className="size-2 rounded-full"
            style={{ background: p.color }}
          />
          <span>{p.name}</span>
          <span className="num ml-auto pl-3 font-medium text-text">
            {format(Number(p.value ?? 0))}
          </span>
        </p>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------------------------- Line */
export interface LineChartProps<T extends Record<string, string | number>> {
  title: string;
  description?: string;
  data: T[];
  x: keyof T & string;
  series: Series[];
  format?: (n: number) => string;
  height?: number;
  className?: string | undefined;
}

export function LineChart<T extends Record<string, string | number>>({
  title,
  description,
  data,
  x,
  series,
  format = (n) => n.toLocaleString('en-IN'),
  height,
  className,
}: LineChartProps<T>) {
  return (
    <ChartFrame
      title={title}
      {...(description ? { description } : {})}
      legend={series}
      {...(height ? { height } : {})}
      {...(className ? { className } : {})}
      table={{
        columns: [x, ...series.map((s) => s.label)],
        rows: data.map((d) => [String(d[x]), ...series.map((s) => format(Number(d[s.key])))]),
      }}
    >
      <ResponsiveContainer width="100%" height="100%">
        <RLineChart
          accessibilityLayer={false}
          data={data as Record<string, string | number>[]}
          margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
        >
          <CartesianGrid vertical={false} stroke="var(--sh-border)" />
          <XAxis dataKey={x as string} {...axisProps} dy={6} />
          <YAxis {...axisProps} width={48} tickFormatter={(v: number) => format(v)} />
          <RTooltip
            cursor={{ stroke: 'var(--sh-border-strong)', strokeWidth: 1 }}
            content={(p) => <TooltipBox {...(p as object)} format={format} />}
          />
          {series.map((s, i) => (
            <Line
              key={s.key}
              dataKey={s.key}
              name={s.label}
              type="monotone"
              stroke={seriesColor(i)}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--sh-surface)' }}
              isAnimationActive={false}
            />
          ))}
        </RLineChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

/* -------------------------------------------------------------------------------------- Bar */
export interface BarChartProps<T extends Record<string, string | number>> {
  title: string;
  description?: string;
  data: T[];
  x: keyof T & string;
  series: Series[];
  format?: (n: number) => string;
  height?: number;
  className?: string | undefined;
}

/** Bar with 4 px rounded data end, rising from the baseline (transform only). */
function GrowBar(props: {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fill?: string;
  index?: number;
}) {
  const { x = 0, y = 0, width = 0, height = 0, fill, index = 0 } = props;
  const spring = usePreset('smooth');
  if (height <= 0 || width <= 0) return null;
  const r = Math.min(4, width / 2, height);
  const d = `M${x},${y + height} V${y + r} Q${x},${y} ${x + r},${y} H${x + width - r} Q${x + width},${y} ${x + width},${y + r} V${y + height} Z`;
  return (
    <m.path
      d={d}
      fill={fill}
      style={{ originY: 1, transformBox: 'fill-box' }}
      initial={{ scaleY: 0 }}
      animate={{ scaleY: 1 }}
      transition={{ ...spring, delay: Math.min(index, 10) * 0.02 }}
    />
  );
}

export function BarChart<T extends Record<string, string | number>>({
  title,
  description,
  data,
  x,
  series,
  format = (n) => n.toLocaleString('en-IN'),
  height,
  className,
}: BarChartProps<T>) {
  return (
    <ChartFrame
      title={title}
      {...(description ? { description } : {})}
      legend={series}
      {...(height ? { height } : {})}
      {...(className ? { className } : {})}
      table={{
        columns: [x, ...series.map((s) => s.label)],
        rows: data.map((d) => [String(d[x]), ...series.map((s) => format(Number(d[s.key])))]),
      }}
    >
      <ResponsiveContainer width="100%" height="100%">
        <RBarChart
          accessibilityLayer={false}
          data={data as Record<string, string | number>[]}
          margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
          barCategoryGap="24%"
          barGap={3}
        >
          <CartesianGrid vertical={false} stroke="var(--sh-border)" />
          <XAxis dataKey={x as string} {...axisProps} dy={6} />
          <YAxis {...axisProps} width={48} tickFormatter={(v: number) => format(v)} />
          <RTooltip
            cursor={{ fill: 'var(--sh-hover)' }}
            content={(p) => <TooltipBox {...(p as object)} format={format} />}
          />
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              fill={seriesColor(i)}
              isAnimationActive={false}
              shape={(p: object) => <GrowBar {...p} />}
            />
          ))}
        </RBarChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

/* ------------------------------------------------------------------------------------ Donut */
export interface DonutChartProps {
  title: string;
  description?: string;
  data: { key: string; label: string; value: number }[];
  /** Big number in the centre (pre-formatted) and its caption. */
  centerValue?: string;
  centerLabel?: string;
  format?: (n: number) => string;
  className?: string | undefined;
}

export function DonutChart({
  title,
  description,
  data,
  centerValue,
  centerLabel,
  format = (n) => n.toLocaleString('en-IN'),
  className,
}: DonutChartProps) {
  const total = data.reduce((a, d) => a + d.value, 0);
  const spring = usePreset('smooth');
  return (
    <ChartFrame
      title={title}
      {...(description ? { description } : {})}
      height={200}
      {...(className ? { className } : {})}
      table={{
        columns: [title, '#', '%'],
        rows: data.map((d) => [
          d.label,
          format(d.value),
          formatPercent(total ? d.value / total : 0),
        ]),
      }}
    >
      <div className="flex h-full items-center gap-6">
        <m.div
          className="relative size-[180px] shrink-0"
          initial={{ rotate: -30, opacity: 0 }}
          animate={{ rotate: 0, opacity: 1 }}
          transition={spring}
        >
          <ResponsiveContainer width="100%" height="100%">
            <PieChart accessibilityLayer={false}>
              <Pie
                rootTabIndex={-1}
                data={data}
                dataKey="value"
                nameKey="label"
                innerRadius="70%"
                outerRadius="100%"
                paddingAngle={1.5}
                cornerRadius={4}
                stroke="var(--sh-surface)"
                strokeWidth={2}
                isAnimationActive={false}
              >
                {data.map((d, i) => (
                  <Cell key={d.key} fill={seriesColor(i)} />
                ))}
              </Pie>
              <RTooltip content={(p) => <TooltipBox {...(p as object)} format={format} />} />
            </PieChart>
          </ResponsiveContainer>
          {centerValue && (
            <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
              <span className="num text-title-2">{centerValue}</span>
              {centerLabel && <span className="text-caption text-text-2">{centerLabel}</span>}
            </div>
          )}
        </m.div>
        <ul className="flex min-w-0 flex-1 flex-col gap-2">
          {data.map((d, i) => (
            <li key={d.key} className="flex items-center gap-2 text-callout">
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-full"
                style={{ background: seriesColor(i) }}
              />
              <span className="min-w-0 flex-1 truncate text-text-2">{d.label}</span>
              <span className="num font-medium text-text">{format(d.value)}</span>
            </li>
          ))}
        </ul>
      </div>
    </ChartFrame>
  );
}

/* ----------------------------------------------------------------------------------- Funnel */
export interface FunnelChartProps {
  title: string;
  description?: string;
  stages: { key: string; label: string; value: number }[];
  className?: string | undefined;
  /** e.g. (r) => `${r}% move on` (translated). */
  conversionLabel?: (pct: string) => string;
}

/** Funnel as horizontal bars from a shared left edge, with step conversion between stages. */
export function FunnelChart({
  title,
  description,
  stages,
  className,
  conversionLabel,
}: FunnelChartProps) {
  const max = Math.max(1, ...stages.map((s) => s.value));
  const spring = usePreset('smooth');
  return (
    <ChartFrame
      title={title}
      {...(description ? { description } : {})}
      height={stages.length * 52}
      {...(className ? { className } : {})}
      table={{
        columns: [title, '#', '%'],
        rows: stages.map((s, i) => [
          s.label,
          s.value,
          i === 0 ? '—' : formatPercent(s.value / Math.max(1, stages[i - 1]?.value ?? 1)),
        ]),
      }}
    >
      <ol className="flex h-full flex-col justify-between">
        {stages.map((s, i) => {
          const prev = stages[i - 1]?.value;
          const pct = prev ? formatPercent(s.value / prev, 'en-IN', 0) : null;
          return (
            <li key={s.key} className="grid grid-cols-[96px_1fr_auto] items-center gap-3">
              <span className="truncate text-callout text-text-2">{s.label}</span>
              <span className="relative h-7 overflow-hidden rounded-[4px] bg-surface-2">
                <m.span
                  className="absolute inset-y-0 left-0 w-full origin-left rounded-[4px]"
                  style={{ background: seriesColor(0), opacity: 1 - i * 0.12 }}
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: s.value / max }}
                  transition={{ ...spring, delay: i * 0.04 }}
                />
              </span>
              <span className="flex w-40 items-baseline justify-end gap-2 whitespace-nowrap">
                <span className="num text-body font-semibold">{s.value}</span>
                {pct && (
                  <span className="num text-caption text-text-2">
                    {conversionLabel ? conversionLabel(pct) : pct}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </ChartFrame>
  );
}
