'use client';

import { TRPCClientError } from '@trpc/client';
import { formatDate, formatMoney, formatMonth } from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export { useCan } from '../org/hooks';
export type RouterOutputs = All;
export type RunListItem = All['payrollRun']['runs']['list'][number];
export type RunDetail = All['payrollRun']['runs']['get'];
export type RunChecks = All['payrollRun']['runs']['checks'];
export type CheckRow = RunChecks['checks'][number];
export type PersonRow = All['payrollRun']['runs']['people'][number];
export type Sheet = All['payrollRun']['runs']['sheet'];
export type SheetLine = Sheet['sections'][number]['lines'][number];
export type VarianceView = All['payrollRun']['runs']['variance'];
export type VarianceRow = VarianceView['people'][number];
export type AdjustmentRow = All['payrollRun']['adjustments']['list'][number];
export type AdjustmentType = All['payrollRun']['adjustments']['types'][number];
export type HoldRow = All['payrollRun']['holds']['list'][number];
export type GroupView = All['payrollRun']['groups']['list'][number];

/** Turns an API error into a translated message: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('payrollRun.errors');
  const th = useTranslations('hiring.errors.approvals');
  const tr = useTranslations('rules.errors.rules');
  const locale = useLocale();
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.payrollRun\./, '');
      if (own !== message && own.length > 0) {
        const flat = own.replace(/^stage\./, 'stage.');
        // Who was already paid, where that is what stops a lock.
        const paid = (error as { data?: { paidNames?: string[] } }).data?.paidNames;
        const names = paid?.length ? ` ${paid.join(', ')}` : '';
        const none = (error as { data?: { noPayRun?: { month: string; why: string } } }).data
          ?.noPayRun;
        if (none)
          return t('formerNoPayRun', {
            month: formatMonth(none.month, locale, true),
            why: t(`noPayRunWhy.${none.why}` as never),
          });
        if (t.has(flat as never)) return t(flat as never) + names;
      }
      const approvals = message.replace(/^errors\.approvals\./, '');
      if (approvals !== message && th.has(approvals as never)) return th(approvals as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message === 'errors.core.makerChecker') return th('makerChecker');
      // A lock refused over a rule value reopened since the run was sent.
      if (message === 'errors.rules.unverifiedInUse') return tr('unverifiedInUse');
      return t('generic');
    },
    [t, th, tr, locale],
  );
}

/** What the signed-in user may do here. The server applies scope and permission again on every call. */
export function useRunAccess() {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  return useMemo(() => {
    const grants = me.data?.grants ?? [];
    const has = (permission: string) =>
      grants.some(
        (g) =>
          g.permission === '*' ||
          g.permission === permission ||
          (g.permission.endsWith('.*') && permission.startsWith(g.permission.slice(0, -1))),
      );
    return {
      ready: me.isSuccess,
      userId: me.data?.userId ?? null,
      read: has('payroll.run.read'),
      prepare: has('payroll.run.prepare'),
      verify: has('payroll.run.verify'),
      approve: has('payroll.run.approve'),
      lock: has('payroll.run.lock'),
      pay: has('payroll.run.pay'),
      results: has('payroll.result.read'),
      adjustmentRequest: has('payroll.adjustment.request'),
      adjustmentRead: has('payroll.adjustment.read'),
      holdRequest: has('payroll.hold.request'),
      holdRead: has('payroll.hold.read'),
      groupRead: has('payroll.group.read'),
      groupManage: has('payroll.group.manage'),
      catalogue: has('payroll.catalogue.manage'),
      rules: has('rules.pack.read'),
    };
  }, [me.data, me.isSuccess]);
}

export const STATUS_TONE = {
  draft: 'neutral',
  verifying: 'accent',
  approving: 'accent',
  approved: 'accent',
  locked: 'positive',
  paid: 'positive',
  cancelled: 'neutral',
} as const;

/**
 * Paise given as text → money in rupees with Indian digit grouping (the transport carries no bigint).
 * Always two decimals: any amount of a run can carry paise, and one view has one format.
 */
export function useMoney() {
  return useCallback(
    (paise: string | bigint | null | undefined): string =>
      paise === null || paise === undefined ? '' : formatMoney(BigInt(paise), { paise: 'always' }),
    [],
  );
}

/** "Aug 2026" for a calendar date's month, never shifted by a zone ("Sept" for September). */
export function useMonthLabel() {
  const locale = useLocale();
  return useCallback(
    (date: string, long = false): string => formatMonth(date, locale, long),
    [locale],
  );
}

/** "26 Jul – 25 Aug 2026". */
export function usePeriodLabel() {
  const locale = useLocale();
  return useCallback(
    (from: string, to: string): string => {
      const part = (date: string, withYear: boolean) =>
        formatDate(date, locale, withYear ? 'medium' : 'short');
      return `${part(from, from.slice(0, 4) !== to.slice(0, 4))} – ${part(to, true)}`;
    },
    [locale],
  );
}

export function useDayLabel() {
  const locale = useLocale();
  return useCallback((date: string): string => formatDate(date, locale), [locale]);
}

/** The name of a run in words: group and month, plus its own name for a supplementary or off-cycle run. */
export function useRunTitle() {
  const t = useTranslations('payrollRun.run');
  const month = useMonthLabel();
  return useCallback(
    (run: Pick<RunListItem, 'groupName' | 'kind' | 'label' | 'periodFrom'>): string =>
      run.kind === 'off_cycle'
        ? t('offCycleTitle', { group: run.groupName, label: run.label ?? '' })
        : run.kind === 'supplementary'
          ? t('supplementaryTitle', {
              group: run.groupName,
              period: month(run.periodFrom, true),
              label: run.label ?? '',
            })
          : t('title', { group: run.groupName, period: month(run.periodFrom, true) }),
    [t, month],
  );
}

/** Parses an amount typed in rupees ("5000", "5,000.50") into paise text, or null. */
export function rupeesToPaise(input: string): string | null {
  const text = input.replace(/[,\s₹]/g, '');
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const paise = BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
  return paise > 0n ? paise.toString() : null;
}
