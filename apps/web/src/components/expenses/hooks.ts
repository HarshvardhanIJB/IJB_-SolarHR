'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { dayFirst } from '@solarhr/module-expenses/client';
import { formatMoney, type Tone } from '@solarhr/ui';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export type RouterOutputs = All;
export type ClaimDetail = All['expenses']['claims']['get'];
export type ClaimSummary = All['expenses']['claims']['mine']['claims'][number];
export type BillView = ClaimDetail['bills'][number];
export type VerifyRow = All['expenses']['verify']['queue']['claims'][number];
export type SpendReport = All['expenses']['spend']['report'];
export type DimensionRow = All['expenses']['settings']['dimensions']['list'][number];
export type MappingRow = All['expenses']['settings']['mappings']['list'][number];

/** Turns an API error into words: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('expenses.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.expenses\./, '').replace(/\./g, '_');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message.startsWith('errors.documents.')) return t('document');
      if (message === 'errors.core.makerChecker') return t('makerChecker');
      if (message === 'errors.approvals.subjectChecker') return t('subjectChecker');
      return t('generic');
    },
    [t],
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

/** "30 Sep 2026" from "2026-09-30": day first, never through a Date. */
export function useDay() {
  return useCallback(
    (date: string | null | undefined): string => (date ? dayFirst(date) : '—'),
    [],
  );
}

/** What the signed-in user may do here. The server applies permission and scope again on every call. */
export function useExpenseAccess() {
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
      create: has('expenses.claim.create'),
      read: has('expenses.claim.read'),
      raise: has('expenses.claim.raise'),
      verify: has('expenses.claim.verify'),
      pay: has('expenses.claim.pay'),
      originals: has('expenses.originals.record'),
      spend: has('expenses.spend.read'),
      settings: has('expenses.settings.read'),
      manage: has('expenses.settings.manage'),
      tally: has('expenses.export.tally'),
      rules: has('rules.pack.read'),
    };
  }, [me.data, me.isSuccess]);
}

export const STATUS_TONE: Record<string, Tone> = {
  draft: 'neutral',
  submitted: 'accent',
  verified: 'accent',
  approved: 'positive',
  paid: 'positive',
  sent_back: 'warning',
  rejected: 'negative',
  withdrawn: 'neutral',
};

/** Opens a signed link in the same tab (a download or a bill file). */
export function openLink(url: string, fileName?: string): void {
  const link = document.createElement('a');
  link.href = url;
  if (fileName) link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Saves text as a file in the browser (the Tally file). */
export function saveText(text: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  openLink(url, fileName);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
