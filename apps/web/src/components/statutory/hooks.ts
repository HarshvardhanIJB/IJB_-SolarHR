'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { dayLabel, monthLabel } from '@solarhr/module-statutory/client';
import { formatMoney } from '@solarhr/ui';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export type RouterOutputs = All;
export type CalendarView = All['statutory']['calendar']['get'];
export type CalendarRow = CalendarView['rows'][number];
export type FilingView = All['statutory']['filing']['get'];
export type ChallanRow = All['statutory']['challan']['list'][number];
export type SettingsView = All['statutory']['settings']['get'];
export type LayoutRow = All['statutory']['settings']['layouts'][number];
export type TemplateRow = All['statutory']['registers']['templates'][number];
export type RegisterFile = All['statutory']['registers']['list'][number];

/** Turns an API error into words: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('statutory.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.statutory\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message === 'errors.core.makerChecker') return t('makerChecker');
      return t('generic');
    },
    [t],
  );
}

/** What the signed-in user may do here. The server applies permission and scope again on every call. */
export function useStatutoryAccess() {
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
      calendar: has('statutory.calendar.read'),
      read: has('statutory.filing.read'),
      prepare: has('statutory.filing.prepare'),
      generate: has('statutory.filing.generate'),
      download: has('statutory.filing.download'),
      record: has('statutory.challan.record'),
      confirm: has('statutory.challan.confirm'),
      registers: has('statutory.register.read'),
      settings: has('statutory.settings.manage'),
      muster: has('statutory.muster.read'),
      musterLayout: has('statutory.muster_layout.manage'),
      musterNote: has('statutory.muster_note.write'),
    };
  }, [me.data, me.isSuccess]);
}

/** Starts the browser's download of a short-lived signed link. */
export function saveLink(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** A calendar date, day first ("30 Sep 2026"). */
export function useDayLabel() {
  return useCallback((date: string): string => dayLabel(date.slice(0, 10)), []);
}

/** "September 2026" from any ISO date or instant text. */
export function useMonthLabel() {
  return useCallback((date: string): string => monthLabel(date.slice(0, 10)), []);
}

/** Paise given as text → rupees with Indian digit grouping and always two decimals. */
export function useMoney() {
  return useCallback(
    (paise: string | bigint | null | undefined): string =>
      paise === null || paise === undefined ? '' : formatMoney(BigInt(paise), { paise: 'always' }),
    [],
  );
}

export const STATUS_TONE = {
  upcoming: 'neutral',
  due_soon: 'warning',
  overdue: 'negative',
  filed: 'accent',
  paid: 'positive',
} as const;

/** The state's name for the two-letter code, where it is one of the seeded states; else the code. */
export const STATE_NAMES: Record<string, string> = {
  MH: 'Maharashtra',
  GJ: 'Gujarat',
  RJ: 'Rajasthan',
  KA: 'Karnataka',
  TN: 'Tamil Nadu',
  DL: 'Delhi',
};
