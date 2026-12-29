'use client';

import {
  Badge,
  Banner,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  cn,
  toast,
  useIsPhone,
} from '@solarhr/ui';
import { ArrowDownRight, ArrowUpRight, Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  useDayLabel,
  useErrorText,
  useMoney,
  useMonthLabel,
  useRunAccess,
  type RunDetail,
  type VarianceRow,
} from './hooks';
import { LoadError } from '../load-error';
import { useAsk } from './use-ask';
import { useLostRefusal } from './use-lost-refusal';

/**
 * Change from last month, per person and in total, ranked by the size of the change, with the reasons
 * the system can name. People over the threshold (held as data) are marked to look at; the verifier
 * marks each one as looked at before the run goes on.
 */
export function VariancePanel({ run }: { run: RunDetail }) {
  const t = useTranslations('payrollRun.variance');
  const errorText = useErrorText();
  const access = useRunAccess();
  const money = useMoney();
  const month = useMonthLabel();
  const day = useDayLabel();
  const utils = trpc.useUtils();
  const phone = useIsPhone();
  const variance = trpc.payrollRun.runs.variance.useQuery({ runId: run.id }, { retry: false });
  const [sort, setSort] = useState<'change' | 'name'>('change');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const lost = useLostRefusal(errorText);
  // The mutation only remembers the last call, so refusals are kept here, each with the version of
  // the run it was about: a later computation or stage makes it stale.
  const version = JSON.stringify([run.status, run.compute.at]);
  const [refused, setRefused] = useState<ReadonlyMap<string, Refusal>>(new Map());
  const [bulkRefused, setBulkRefused] = useState<Refusal | null>(null);
  const forget = (personIds: string[]) =>
    setRefused((old) => {
      const next = new Map(old);
      for (const id of personIds) next.delete(id);
      return next;
    });
  const mark = trpc.payrollRun.stages.markReviewed.useMutation({
    onMutate: ({ personIds }) => {
      forget(personIds);
      // Any new tick overtakes what was said about marking them all.
      setBulkRefused(null);
      return { version };
    },
    onError: (error, { personIds }, asked) => {
      lost.onError(error);
      const refusal = { error, version: asked?.version ?? version };
      const [only] = personIds;
      if (personIds.length === 1 && only) setRefused((old) => new Map(old).set(only, refusal));
      else setBulkRefused(refusal);
    },
    onSuccess: () => {
      toast({ title: t('marked'), tone: 'positive' });
      void utils.payrollRun.invalidate();
    },
  });
  const markAll = useAsk<string[]>();
  const rows = useMemo(() => {
    const list = (variance.data?.people ?? []).filter((p) => !onlyFlagged || p.flagged);
    // The biggest change first; people with the same change keep a fixed order (by name), never by id.
    return [...list].sort((a, b) => {
      if (sort === 'name') return a.personName.localeCompare(b.personName);
      const x = absBig(b.net.change) - absBig(a.net.change);
      return x > 0n ? 1 : x < 0n ? -1 : a.personName.localeCompare(b.personName);
    });
  }, [variance.data, sort, onlyFlagged]);
  if (variance.isLoading)
    return (
      <div className="rounded-card border border-border bg-surface">
        <SkeletonTable />
      </div>
    );
  if (variance.isLoadingError)
    return <LoadError query={variance} title={errorText(variance.error)} />;
  const data = variance.data;
  if (!data) return null;
  // A refresh that failed leaves the figures on screen with the error above them.
  const failed = variance.isError ? (
    <LoadError query={variance} title={errorText(variance.error)} />
  ) : null;
  if (!data.available)
    return (
      <div className="flex flex-col gap-4">
        {failed}
        <EmptyState illustration="chart" title={t('none')} />
      </div>
    );
  const canMark = access.verify && run.status === 'verifying';
  const unreviewed = rows.filter((r) => r.flagged && !r.reviewed).map((r) => r.personId);
  const maxChange = rows.reduce((a, r) => {
    const v = absBig(r.net.change);
    return v > a ? v : a;
  }, 1n);
  const percent = `${Number(BigInt(data.thresholds.percentBp)) / 100}%`;
  /** Why the pay changed; the change of a rule is named, with the day it took effect. */
  const reasonsOf = (row: VarianceRow) =>
    row.reasons
      .flatMap((reason) =>
        reason === 'rule_version' && row.rules.length > 0
          ? row.rules.map((rule) => t('ruleChanged', { rule: rule.name, date: day(rule.from) }))
          : [t(`reason.${reason}` as never)],
      )
      .join(' · ');
  const markButton = (row: VarianceRow) =>
    canMark && row.flagged && !row.reviewed ? (
      <Button
        size="sm"
        loading={mark.isPending}
        onClick={() => mark.mutate({ runId: run.id, personIds: [row.personId] })}
        data-testid="mark-reviewed"
      >
        {t('lookedAt')}
      </Button>
    ) : null;
  const refusalOf = (row: VarianceRow) =>
    refused.get(row.personId)?.version === version && !row.reviewed ? (
      <p role="alert" className="whitespace-normal text-callout text-negative-ink">
        {errorText(refused.get(row.personId)?.error)}
      </p>
    ) : null;
  return (
    <div className="flex flex-col gap-4" data-testid="variance">
      {failed}
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="text-callout text-text-2">
          {t('subtitle', { period: month(data.previousPeriodFrom ?? run.periodFrom, true) })}
        </p>
        <p className="text-callout text-text-2">
          {t('threshold', { percent, amount: money(data.thresholds.amount) })}
        </p>
      </div>
      <div
        className="flex flex-wrap items-center gap-x-5 gap-y-1 text-body"
        data-testid="variance-total"
      >
        <span className="font-semibold">{t('total')}</span>
        <span className="num">
          <span className="text-text-2">{t('was')}</span> {money(data.totals.net.previous)}
        </span>
        <span className="num">
          <span className="text-text-2">{t('now')}</span> {money(data.totals.net.current)}
        </span>
        <Change value={data.totals.net.change} money={money} />
        <Badge>{t('flagged', { count: data.flagged })}</Badge>
        {data.unreviewed > 0 && (
          <Badge tone="warning">{t('unreviewed', { count: data.unreviewed })}</Badge>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Select
          className="w-full sm:w-52"
          aria-label={t('sortLabel')}
          value={sort}
          onValueChange={(v) => setSort(v as 'change' | 'name')}
          options={(['change', 'name'] as const).map((k) => ({
            value: k,
            label: `${t('sortLabel')}: ${t(`sort.${k}`)}`,
          }))}
        />
        <Checkbox
          checked={onlyFlagged}
          onCheckedChange={(v) => setOnlyFlagged(v === true)}
          label={t('onlyFlagged')}
        />
        {canMark && unreviewed.length > 0 && (
          <Button
            size="sm"
            loading={mark.isPending}
            onClick={() => markAll.ask(unreviewed)}
            data-testid="mark-all"
          >
            {t('markAll')}
          </Button>
        )}
      </div>
      {canMark && data.unreviewed > 0 && <Banner tone="warning" title={t('mustReview')} />}
      {bulkRefused?.version === version && data.unreviewed > 0 && (
        <Banner tone="negative" title={errorText(bulkRefused.error)} />
      )}
      <ConfirmDialog
        open={markAll.asked !== null}
        onOpenChange={markAll.onOpenChange}
        title={t('markAllTitle', { count: markAll.asked?.length ?? 0 })}
        description={t('markAllText', {
          previous: money(data.totals.net.previous),
          current: money(data.totals.net.current),
        })}
        confirmLabel={t('markAll')}
        cancelLabel={t('notYet')}
        onConfirm={() => markAll.asked && mark.mutate({ runId: run.id, personIds: markAll.asked })}
      />
      {phone ? (
        <ul
          className="divide-y divide-border rounded-card border border-border bg-surface"
          aria-label={t('tableLabel')}
          data-testid="variance-list"
        >
          {rows.map((row) => (
            <li
              key={row.personId}
              className="flex flex-col gap-1 px-4 py-3"
              data-testid="variance-row"
              data-flagged={row.flagged}
              data-reviewed={row.reviewed}
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 text-body font-medium">{row.personName}</span>
                <Change value={row.net.change} money={money} />
              </span>
              <ChangeBar row={row} maxChange={maxChange} />
              <span className="num text-callout text-text-2">
                {money(row.net.previous)} → {money(row.net.current)}
              </span>
              <span className="text-callout text-text-2">{reasonsOf(row)}</span>
              <span className="flex flex-wrap items-center justify-between gap-2">
                <LookState row={row} />
                {markButton(row)}
              </span>
              {refusalOf(row)}
            </li>
          ))}
        </ul>
      ) : (
        <Table
          label={t('tableLabel')}
          pinFirstColumn
          maxHeight="calc(100dvh - 72px)"
          data-testid="variance-list"
        >
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('person')}</TableHeaderCell>
              <TableHeaderCell align="right">{t('was')}</TableHeaderCell>
              <TableHeaderCell align="right">{t('now')}</TableHeaderCell>
              {/* Over the bar and its figure. */}
              <TableHeaderCell align="right" colSpan={2}>
                {t('change')}
              </TableHeaderCell>
              <TableHeaderCell>{t('reasons')}</TableHeaderCell>
              <TableHeaderCell>{t('look')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={row.personId}
                data-testid="variance-row"
                data-flagged={row.flagged}
                data-reviewed={row.reviewed}
              >
                <TableCell header className="font-medium">
                  {row.personName}
                </TableCell>
                <TableCell align="right" className="text-text-2">
                  {money(row.net.previous)}
                </TableCell>
                <TableCell align="right">{money(row.net.current)}</TableCell>
                <TableCell className="w-[112px] min-w-[112px]">
                  <ChangeBar row={row} maxChange={maxChange} />
                </TableCell>
                <TableCell align="right">
                  <Change value={row.net.change} money={money} />
                </TableCell>
                <TableCell className="min-w-[200px] whitespace-normal text-text-2">
                  {reasonsOf(row)}
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-3">
                    <LookState row={row} />
                    {markButton(row)}
                  </span>
                  {refusalOf(row)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

/** Whether a marked change still needs a look; nothing for a person who was not marked. */
function LookState({ row }: { row: VarianceRow }) {
  const t = useTranslations('payrollRun.variance');
  if (!row.flagged) return null;
  return (
    <Badge
      tone={row.reviewed ? 'positive' : 'warning'}
      icon={row.reviewed ? <Check aria-hidden="true" /> : undefined}
    >
      {row.reviewed ? t('reviewed') : t('lookAt')}
    </Badge>
  );
}

interface Refusal {
  error: unknown;
  version: string;
}

const absBig = (x: string) => {
  const v = BigInt(x);
  return v < 0n ? -v : v;
};

/**
 * The size of the change beside the biggest one on screen. Amber while a marked person still needs a
 * look, else neutral. Decoration only: the figure, its sign and the review state are in words.
 */
function ChangeBar({ row, maxChange }: { row: VarianceRow; maxChange: bigint }) {
  const share = Math.min(1, Number((absBig(row.net.change) * 1000n) / maxChange) / 1000);
  return (
    <span
      aria-hidden="true"
      className="block h-[6px] w-full overflow-hidden rounded-[3px] bg-surface-3"
    >
      <span
        className={cn(
          'block h-full rounded-[3px]',
          row.flagged && !row.reviewed ? 'bg-signal' : 'bg-text-3',
        )}
        style={{ width: `${share * 100}%` }}
      />
    </span>
  );
}

function Change({ value, money }: { value: string; money: (v: string) => string }) {
  const v = BigInt(value);
  const up = v > 0n;
  return (
    <span
      className="num inline-flex items-center gap-1 whitespace-nowrap font-semibold"
      data-testid="change"
    >
      {v === 0n ? null : up ? (
        <ArrowUpRight aria-hidden="true" className="size-[14px] text-text-2" />
      ) : (
        <ArrowDownRight aria-hidden="true" className="size-[14px] text-text-2" />
      )}
      {v < 0n ? '−' : up ? '+' : ''}
      {money((v < 0n ? -v : v).toString())}
    </span>
  );
}

export type { VarianceRow };
