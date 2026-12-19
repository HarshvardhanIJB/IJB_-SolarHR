'use client';

import { chooseDefaultPeriod, namesCompany } from '@solarhr/module-period-close/client';
import { dateLocale } from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export { useCan } from '../org/hooks';
export { formatDay, formatMinutes } from '../attendance/hooks';
export type RouterOutputs = All;
export type PeriodItem = All['periodClose']['periods']['recent']['periods'][number];
export type TeamView = All['periodClose']['team']['get'];
export type MemberView = TeamView['members'][number];
export type GroupView = All['periodClose']['line']['get']['groups'][number];
export type LineView = All['periodClose']['line']['get'];
export type DaysView = All['periodClose']['team']['days'];
export type ChecksView = All['periodClose']['checks']['get'];
export type CheckRow = ChecksView['checks'][number];
export type RegisterView = All['periodClose']['register']['get'];
export type PayableRow = RegisterView['people'][number];
export type OvertimeRow = All['periodClose']['overtime']['list'][number];
export type OvertimeStatus = All['periodClose']['overtime']['status'];
export type CloseRequest = All['periodClose']['close']['requests'][number];
export type AdjustmentRow = All['periodClose']['adjustments']['list'][number];
export type SettingsRow = All['periodClose']['settings']['list'][number];

/** Turns an API error into a translated message: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('periodClose.errors');
  const ta = useTranslations('attendance.errors');
  const tl = useTranslations('leave.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.periodClose\./, '');
      if (own !== message && t.has(own as never)) return t(own as never);
      const att = message.replace(/^errors\.attendance\./, '');
      if (att !== message && ta.has(att as never)) return ta(att as never);
      const lea = message.replace(/^errors\.leave\./, '');
      if (lea !== message && tl.has(lea as never)) return tl(lea as never);
      if (message === 'errors.approvals.subjectChecker') return ta('approvals_subjectChecker');
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      return t('generic');
    },
    [t, ta, tl],
  );
}

/** What the signed-in user may do here. The server applies scope and permission again on every call. */
export function useCloseAccess() {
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
      verifyTeam: has('period.verify.team'),
      verifyLine: has('period.verify.line') || has('period.period.read'),
      behalf: has('period.verify.behalf'),
      periods: has('period.period.read') || has('period.verify.line'),
      prepare: has('period.close.prepare'),
      reopen: has('period.close.reopen'),
      snapshot: has('period.snapshot.read'),
      cycleManage: has('period.cycle.manage'),
      overtime: has('period.overtime.read'),
      overtimeCompute: has('period.overtime.compute'),
      adjustments: has('period.adjustment.read'),
      adjustmentRequest: has('period.adjustment.request'),
    };
  }, [me.data, me.isSuccess]);
}

export const PERIOD_TONE = {
  open: 'neutral',
  verification: 'accent',
  ready: 'positive',
  closed: 'positive',
  reopened: 'warning',
} as const;

export const MEMBER_TONE = {
  confirmed: 'positive',
  stale: 'warning',
  unconfirmed: 'neutral',
} as const;

export const GROUP_TONE = {
  confirmed: 'positive',
  partial: 'accent',
  ready: 'accent',
  waiting: 'neutral',
  empty: 'neutral',
} as const;

/** "26 Sep – 25 Oct 2026" for a period, in the viewer's locale (dates are calendar dates, never shifted by a zone). */
export function usePeriodLabel() {
  const locale = useLocale();
  return useCallback(
    (from: string, to: string): string => {
      const part = (date: string, withYear: boolean) =>
        new Intl.DateTimeFormat(dateLocale(locale), {
          day: 'numeric',
          month: 'short',
          ...(withYear ? { year: 'numeric' } : {}),
          timeZone: 'UTC',
        }).format(new Date(`${date}T00:00:00Z`));
      return `${part(from, from.slice(0, 4) !== to.slice(0, 4))} – ${part(to, true)}`;
    },
    [locale],
  );
}

/** `7.5` for thousandths of a day (never a float in the data: this is only for the screen). */
export function dayText(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const frac = milli % 1000;
  return frac === 0
    ? String(whole)
    : `${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/**
 * The periods the signed-in user can see and the one chosen (kept in the address as `?period=`).
 * Until a choice is made the latest ended period that is not closed opens.
 */
export function usePeriodChoice() {
  const query = trpc.periodClose.periods.recent.useQuery({ monthsBack: 6 }, { retry: false });
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const periods = useMemo(() => query.data?.periods ?? [], [query.data]);
  const wanted = params.get('period');
  const preferred = query.data?.preferredEntityIds ?? [];
  const chosen = periods.find((p) => p.id === wanted) ?? chooseDefaultPeriod(periods, preferred);
  const choose = useCallback(
    (id: string) => router.replace(`${pathname}?period=${id}`, { scroll: false }),
    [router, pathname],
  );
  return {
    periods,
    period: chosen ?? null,
    /** Whose period it is, when the screen has to say: null while only the viewer's own is listed. */
    company:
      chosen && namesCompany(periods, chosen, preferred) ? (chosen.legalEntityName ?? null) : null,
    choose,
    today: query.data?.today ?? null,
    loading: query.isLoading,
    error: query.error,
    isError: query.isError,
  };
}
