'use client';

import { dateLocale } from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export { useCan } from '../org/hooks';
export type RouterOutputs = All;
export type MyBalances = All['leave']['me']['balances'];
export type BalanceView = MyBalances['balances'][number];
export type LedgerEntry = All['leave']['me']['ledger'][number];
export type RequestRow = All['leave']['requests']['list'][number];
export type Preview = All['leave']['me']['preview'];
export type TeamCalendar = All['leave']['team']['calendar'];
export type LeaveTypeRow = All['leave']['types']['list'][number];
export type CalendarRow = All['leave']['calendars']['list'][number];
export type CalendarDetail = All['leave']['calendars']['get'];
export type PersonHoliday = All['leave']['me']['holidays'][number];
export type LossOfPayRow = All['leave']['lop']['register'][number];
export type AdjustmentRow = All['leave']['adjustments']['list'][number];
export type Overview = All['leave']['balances']['overview'];

/** Turns an API error into a translated message: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('leave.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      return errorKeyText(t, message);
    },
    [t],
  );
}

type ErrorTranslator = ReturnType<typeof useTranslations<'leave.errors'>>;

/** Text for a server error key (`errors.leave.overlap`), or the generic message. */
export function errorKeyText(
  t: ErrorTranslator,
  message: string,
  params?: Record<string, string | number>,
): string {
  const key = message
    .replace(/^errors\.leave\./, '')
    .replace(/^errors\.attendance\./, 'attendance_')
    .replace(/^errors\./, '');
  if (key && key !== message && t.has(key as never)) return t(key as never, params as never);
  if (message === 'errors.approvals.subjectChecker') return t('approvals_subjectChecker');
  if (message === 'errors.core.accessDenied') return t('accessDenied');
  return t('generic');
}

/** What the signed-in user may do here. The server applies scope again on every call. */
export function useAccess() {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  return useMemo(() => {
    const grants = me.data?.grants ?? [];
    const matches = (permission: string, granted: string) =>
      granted === '*' ||
      granted === permission ||
      (granted.endsWith('.*') && permission.startsWith(granted.slice(0, -1)));
    const has = (permission: string) => grants.some((g) => matches(permission, g.permission));
    const wide = (permission: string) =>
      grants.some((g) => matches(permission, g.permission) && g.scopeType !== 'self');
    return {
      ready: me.isSuccess,
      balances: has('leave.balance.read'),
      apply: has('leave.request.create'),
      requests: has('leave.request.read'),
      team: wide('leave.request.read'),
      holidays: has('leave.holiday.read'),
      holidayManage: has('leave.holiday.manage'),
      types: has('leave.type.read'),
      typeManage: has('leave.type.manage'),
      policy: has('leave.policy.read'),
      // The rules studio the policy is edited in opens only to a grant that reads rule packs.
      rules: has('rules.pack.read'),
      balancesWide: wide('leave.balance.read'),
      adjustments: has('leave.adjustment.read'),
      adjustmentRequest: has('leave.adjustment.request'),
      lop: has('leave.lop.read'),
      lopManage: has('leave.lop.manage'),
      accrualRun: has('leave.accrual.run'),
    };
  }, [me.data, me.isSuccess]);
}

export const STATUS_TONE = {
  pending: 'accent',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
  sent_back: 'warning',
  cancelled: 'neutral',
} as const;

/** Calendar tint per leave category (identity tints from the design system). */
export const CATEGORY_TINT: Record<string, 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8> = {
  earned: 3,
  casual: 4,
  sick: 8,
  comp_off: 6,
  unpaid: 1,
  maternity: 5,
  paternity: 5,
  bereavement: 7,
  optional_holiday: 6,
  custom: 2,
};

/** Date formatting that never shifts with the browser's zone: dates are calendar dates (YYYY-MM-DD). */
export function formatDay(
  date: string,
  locale: string,
  style: 'short' | 'long' | 'weekday' | 'full' = 'short',
): string {
  const options: Intl.DateTimeFormatOptions =
    style === 'weekday'
      ? { weekday: 'short' }
      : style === 'long'
        ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
        : style === 'full'
          ? { day: 'numeric', month: 'short', year: 'numeric' }
          : { day: 'numeric', month: 'short' };
  return new Intl.DateTimeFormat(dateLocale(locale), { ...options, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

/** `Mon, 9 Nov`: weekday and day for rows listing leave days. */
export function formatDayRow(date: string, locale: string): string {
  return new Intl.DateTimeFormat(dateLocale(locale), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

export const toDays = (milli: number): number => milli / 1000;

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/**
 * Remembers what had focus when a sheet opened and gives focus back to it when the sheet closes.
 * The sheet is unmounted by its owner, so the dialog library has no trigger to return focus to.
 */
export function useFocusReturn(): () => void {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);
  return useCallback(() => {
    const target = opener.current;
    setTimeout(() => setTimeout(() => target?.focus(), 0), 0);
  }, []);
}

/** The signed-in person's id (null without a linked person), for telling "mine" from "my team's". */
export function useMyPersonId(): string | null {
  const mine = trpc.leave.me.balances.useQuery(undefined, { staleTime: 60_000, retry: false });
  return mine.data?.personId ?? null;
}
