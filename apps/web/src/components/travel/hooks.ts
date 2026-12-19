'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { dayFirst } from '@solarhr/module-travel/client';
import { formatMoney, type Tone } from '@solarhr/ui';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export type RouterOutputs = All;
export type TripDetail = All['travel']['trips']['get'];
export type TripSummary = All['travel']['trips']['mine']['trips'][number];
export type LegView = TripDetail['legs'][number];
export type Entitlement = All['travel']['trips']['entitlement'];
export type Preview = All['travel']['trips']['preview'];
export type SettlementView = NonNullable<TripDetail['settlement']>;
export type LineView = SettlementView['lines'][number];

/** Turns an API error into words: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('travel.errors');
  const x = useTranslations('expenses.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.travel\./, '').replace(/\./g, '_');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      const theirs = message.replace(/^errors\.expenses\./, '').replace(/\./g, '_');
      if (theirs !== message && theirs.length > 0 && x.has(theirs as never))
        return x(theirs as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message.startsWith('errors.documents.')) return t('document');
      if (message === 'errors.core.makerChecker') return t('makerChecker');
      if (message === 'errors.approvals.subjectChecker') return t('subjectChecker');
      return t('generic');
    },
    [t, x],
  );
}

/** Money text from digit-string paise, always with two decimals (a column of amounts lines up). */
export function useMoney() {
  return useCallback(
    (paise: string | bigint | null | undefined): string =>
      paise === null || paise === undefined ? '—' : formatMoney(BigInt(paise), { paise: 'always' }),
    [],
  );
}

/** "30 Sept 2026" from "2026-09-30": day first, never through a Date. */
export function useDay() {
  return useCallback(
    (date: string | null | undefined): string => (date ? dayFirst(date) : '—'),
    [],
  );
}

/** What the signed-in user may do here. The server applies permission and scope again on every call. */
export function useTravelAccess() {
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
      create: has('travel.trip.create'),
      read: has('travel.trip.read'),
      record: has('travel.payment.record'),
      rules: has('rules.pack.read'),
    };
  }, [me.data, me.isSuccess]);
}

export const STATUS_TONE: Record<string, Tone> = {
  draft: 'neutral',
  submitted: 'accent',
  approved: 'positive',
  advance_paid: 'positive',
  travelled: 'accent',
  settled: 'positive',
  sent_back: 'warning',
  rejected: 'negative',
  cancelled: 'neutral',
};
