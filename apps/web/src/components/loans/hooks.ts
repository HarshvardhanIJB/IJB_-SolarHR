'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { formatMoney, type Tone } from '@solarhr/ui';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export type LoanRow = All['loans']['list'][number];
export type LoanDetail = All['loans']['get'];
export type InstalmentRow = LoanDetail['instalments'][number];

/** Turns an API error into words: server messages are translation keys (`errors.loans.x`). */
export function useLoanError() {
  const t = useTranslations('loans.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.loans\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      return t('generic');
    },
    [t],
  );
}

/** Money text from digit-string paise, two decimals (a column of amounts lines up). */
export function useMoney() {
  return useCallback(
    (paise: string | bigint | null | undefined): string =>
      paise === null || paise === undefined ? '—' : formatMoney(BigInt(paise), { paise: 'always' }),
    [],
  );
}

const DAY = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const MONTH = new Intl.DateTimeFormat('en-IN', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "30 Sep 2026" from "2026-09-30": read as a calendar date, never as the browser's day. */
export function dayText(date: string | null | undefined): string {
  return date ? DAY.format(new Date(`${date}T00:00:00Z`)) : '—';
}

/** "Oct 2026" from "2026-10-01" (or any day of that month). */
export function monthText(date: string | null | undefined): string {
  return date ? MONTH.format(new Date(`${date.slice(0, 7)}-01T00:00:00Z`)) : '—';
}

/** What the signed-in user may do here. The server applies permission and scope again on every call. */
export function useLoanAccess() {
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
      request: has('loans.loan.request'),
      raise: has('loans.loan.raise'),
      read: has('loans.loan.read'),
      disburse: has('loans.loan.disburse'),
      change: has('loans.change.request'),
    };
  }, [me.data, me.isSuccess]);
}

export const STATUS_TONE: Record<string, Tone> = {
  requested: 'accent',
  approved: 'positive',
  disbursed: 'positive',
  repaying: 'accent',
  closed: 'neutral',
  rejected: 'negative',
  withdrawn: 'neutral',
};

export const INSTALMENT_TONE: Record<string, Tone> = {
  scheduled: 'neutral',
  recovered: 'positive',
  short: 'warning',
  cancelled: 'neutral',
};
