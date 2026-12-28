'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Select,
  Skeleton,
  Tag,
  m,
  toast,
  usePreset,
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
  const smooth = usePreset('smooth');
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
  if (variance.isLoading) return <Skeleton className="h-64" rounded="card" />;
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
    const v = BigInt(r.net.change);
    return (v < 0n ? -v : v) > a ? (v < 0n ? -v : v) : a;
  }, 1n);
  const percent = `${Number(BigInt(data.thresholds.percentBp)) / 100}%`;
  return (
    <div className="flex flex-col gap-4" data-testid="variance">
      {failed}
      <div>
        <h2 className="text-title-3">{t('title')}</h2>
        <p className="text-callout text-text-2">
          {t('subtitle', { period: month(data.previousPeriodFrom ?? run.periodFrom, true) })}
        </p>
        <p className="text-callout text-text-2">
          {t('threshold', { percent, amount: money(data.thresholds.amount) })}
        </p>
      </div>
      <Card padding="md" data-testid="variance-total">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <span className="text-headline">{t('total')}</span>
          <span className="num text-callout text-text-2">
            {t('was')} {money(data.totals.net.previous)} → {t('now')}{' '}
            {money(data.totals.net.current)}
          </span>
          <Change value={data.totals.net.change} money={money} />
          <Badge tone={data.flagged > 0 ? 'warning' : 'positive'}>
            {t('flagged', { count: data.flagged })}
          </Badge>
          {data.unreviewed > 0 && (
            <Badge tone="negative" icon={false}>
              {t('unreviewed', { count: data.unreviewed })}
            </Badge>
          )}
        </div>
      </Card>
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
      <ol
        className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface shadow-card"
        aria-label={t('tableLabel')}
        data-testid="variance-list"
      >
        {rows.map((row, i) => (
          <li
            key={row.personId}
            className="grid grid-cols-1 gap-3 px-4 py-3 [content-visibility:auto] [contain-intrinsic-size:auto_5rem] sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto]"
            data-testid="variance-row"
            data-flagged={row.flagged}
            data-reviewed={row.reviewed}
          >
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2">
                <span className="truncate text-body font-medium">{row.personName}</span>
                {row.flagged && (
                  <Badge
                    tone={row.reviewed ? 'positive' : 'warning'}
                    icon={row.reviewed ? <Check /> : undefined}
                  >
                    {row.reviewed ? t('reviewed') : t('lookAt')}
                  </Badge>
                )}
              </span>
              <span className="mt-1 flex flex-wrap gap-1">
                {row.reasons.flatMap((reason) =>
                  // The change of a rule is named: one chip per rule, with the day it took effect.
                  reason === 'rule_version' && row.rules.length > 0
                    ? row.rules.map((rule) => (
                        <Tag
                          key={`rule-${rule.name}`}
                          className="h-auto min-h-6 max-w-full whitespace-normal py-0.5"
                        >
                          {t('ruleChanged', { rule: rule.name, date: day(rule.from) })}
                        </Tag>
                      ))
                    : [<Tag key={reason}>{t(`reason.${reason}` as never)}</Tag>],
                )}
              </span>
            </span>
            <span className="min-w-0">
              <span className="num block text-callout text-text-2">
                {money(row.net.previous)} → {money(row.net.current)}
              </span>
              <span
                aria-hidden="true"
                className="mt-1 block h-2 overflow-hidden rounded-full bg-surface-2"
              >
                <m.span
                  className={
                    BigInt(row.net.change) < 0n
                      ? 'block h-full w-full origin-left rounded-full bg-text-3'
                      : 'block h-full w-full origin-left rounded-full bg-accent'
                  }
                  initial={{ scaleX: 0 }}
                  animate={{
                    scaleX: Math.min(
                      1,
                      Number((absBig(row.net.change) * 1000n) / maxChange) / 1000,
                    ),
                  }}
                  transition={{ ...smooth, delay: Math.min(i, 10) * 0.02 }}
                />
              </span>
            </span>
            <span className="flex items-center justify-between gap-3 sm:justify-end">
              <Change value={row.net.change} money={money} />
              {canMark && row.flagged && !row.reviewed && (
                <Button
                  size="sm"
                  loading={mark.isPending}
                  onClick={() => mark.mutate({ runId: run.id, personIds: [row.personId] })}
                  data-testid="mark-reviewed"
                >
                  {t('lookedAt')}
                </Button>
              )}
            </span>
            {refused.get(row.personId)?.version === version && !row.reviewed && (
              <p role="alert" className="text-callout text-negative-ink sm:col-span-3">
                {errorText(refused.get(row.personId)?.error)}
              </p>
            )}
          </li>
        ))}
      </ol>
    </div>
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

function Change({ value, money }: { value: string; money: (v: string) => string }) {
  const v = BigInt(value);
  const up = v > 0n;
  return (
    <span
      className="num inline-flex items-center gap-1 text-body font-semibold"
      data-testid="change"
    >
      {v === 0n ? null : up ? (
        <ArrowUpRight aria-hidden="true" className="size-4 text-warning" />
      ) : (
        <ArrowDownRight aria-hidden="true" className="size-4 text-positive" />
      )}
      {v < 0n ? '−' : up ? '+' : ''}
      {money((v < 0n ? -v : v).toString())}
    </span>
  );
}

export type { VarianceRow };
