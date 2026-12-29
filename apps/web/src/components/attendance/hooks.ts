'use client';

import { formatDate, weekdayName } from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export { useCan } from '../org/hooks';
export type RouterOutputs = All;
export type PunchStatus = All['attendance']['me']['status'];
export type MonthData = All['attendance']['me']['month'];
export type DayRecord = MonthData['records'][number];
export type DayDetail = All['attendance']['day']['get'];
export type TeamGrid = All['attendance']['team']['grid'];
export type RequestRow = All['attendance']['regularisations']['list'][number];
export type ClaimRow = All['attendance']['claims']['list'][number];
export type ShiftView = All['attendance']['shifts']['list'][number];
export type PatternView = All['attendance']['patterns']['list'][number];
export type RosterRow = All['attendance']['roster']['list'][number];
export type RosterTargets = All['attendance']['roster']['targets'];
export type BoundaryRow = All['attendance']['boundaries']['list'][number];
export type SiteDay = All['attendance']['places']['site'];
export type DeviceRow = All['devices']['list'][number];
export type DeviceReport = All['devices']['preview'];
export type DeviceUsers = All['devices']['users'];
export type DeviceSettings = All['devices']['settings'];
export type PlacedEvent = SiteDay['people'][number]['events'][number];

/** Turns an API error into a translated message: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('attendance.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\.attendance\./, '').replace(/^errors\./, '');
      if (key && key !== message && t.has(key as never)) return t(key as never);
      if (message === 'errors.approvals.subjectChecker') return t('approvals_subjectChecker');
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      return t('generic');
    },
    [t],
  );
}

/** What the signed-in user may do here. The server applies scope again on every call. */
export function useAccess() {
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
    const wide = (permission: string) =>
      grants.some(
        (g) =>
          (g.permission === '*' ||
            g.permission === permission ||
            (g.permission.endsWith('.*') && permission.startsWith(g.permission.slice(0, -1)))) &&
          g.scopeType !== 'self',
      );
    return {
      ready: me.isSuccess,
      punch: has('attendance.punch.self'),
      dutyClose: has('attendance.duty.close'),
      record: has('attendance.record.read'),
      team: wide('attendance.record.read'),
      regularisations: has('attendance.regularisation.read'),
      claims: has('attendance.holiday_work.read'),
      claimsExport: has('attendance.holiday_work.export'),
      rosterRead: has('attendance.roster.read'),
      rosterManage: has('attendance.roster.manage'),
      locationManage: has('attendance.location.manage'),
      locationView: has('attendance.location.view'),
      policy: has('attendance.policy.read'),
      // The rules studio the policy is edited in opens only to a grant that reads rule packs.
      rules: has('rules.pack.read'),
      recompute: has('attendance.record.recompute'),
      // Day codes, the late-arrival review and the company muster.
      codeManage: has('attendance.code.manage'),
      lateReview: wide('attendance.late.read'),
      muster: has('statutory.muster.read'),
      // Verification and period close (WP-21) add their own tabs to the section.
      verifyTeam: has('period.verify.team'),
      periods: has('period.period.read') || has('period.verify.line'),
      overtime: has('period.overtime.read'),
      // Biometric devices (WP-63a).
      deviceRead: has('attendance.device.read'),
      deviceManage: has('attendance.device.manage'),
      deviceImport: has('attendance.device.import'),
    };
  }, [me.data, me.isSuccess]);
}

/** The server's date, time and zone (the organisation's; also the fixed clock of browser tests). */
export function useClock() {
  const query = trpc.attendance.clock.useQuery(undefined, { staleTime: 15_000, retry: false });
  return {
    today: query.data?.today ?? null,
    now: query.data?.now ?? null,
    timeZone: query.data?.timeZone ?? 'Asia/Kolkata',
    ready: query.isSuccess,
    /** The clock could not be read at all, so nothing that needs today's date can be. */
    failed: query.isLoadingError,
    error: query.error,
    refetch: query.refetch,
  };
}

/** HH:MM of an instant in the organisation's zone. */
export function formatClock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

/** `7h 45m`, `45m`, `0m`. */
export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

export const STATUS_TONE = {
  present: 'positive',
  half_day: 'warning',
  absent: 'negative',
  weekly_off: 'neutral',
  holiday: 'accent',
  on_leave: 'accent',
  work_from_home: 'accent',
  on_duty: 'accent',
} as const;

/** Calendar tint per status (identity tints from the design system). */
export const STATUS_TINT: Record<string, 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8> = {
  present: 3,
  half_day: 5,
  absent: 8,
  weekly_off: 1,
  holiday: 6,
  on_leave: 2,
  work_from_home: 4,
  on_duty: 7,
};

/** Flags worth a badge next to the status. */
export const FLAG_TONE: Record<string, 'neutral' | 'warning' | 'negative' | 'accent'> = {
  late: 'warning',
  early_leaving: 'warning',
  half_day_late: 'warning',
  half_day_early: 'warning',
  missing_out: 'negative',
  out_without_in: 'warning',
  duplicate_in: 'neutral',
  duplicate_out: 'neutral',
  in_progress: 'accent',
  auto_checkout: 'neutral',
  auto_checkout_pending: 'neutral',
  regularised: 'accent',
  worked_on_weekly_off: 'accent',
  worked_on_holiday: 'accent',
  worked_on_leave: 'warning',
  half_day_leave: 'neutral',
  below_minimum_hours: 'warning',
  no_roster: 'warning',
  not_in_yet: 'neutral',
  outside_boundary: 'warning',
  over_daily_hours: 'warning',
  over_spread_over: 'warning',
};

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

/** Date formatting that never shifts with the browser's zone: dates are calendar dates (YYYY-MM-DD). */
export function formatDay(
  date: string,
  locale: string,
  style: 'short' | 'long' | 'weekday' = 'short',
): string {
  return style === 'weekday'
    ? weekdayName(date, locale)
    : formatDate(date, locale, style === 'long' ? 'long' : 'short');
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
    // The dialog library restores focus on a timer after unmount; this runs just after it.
    setTimeout(() => setTimeout(() => target?.focus(), 0), 0);
  }, []);
}
