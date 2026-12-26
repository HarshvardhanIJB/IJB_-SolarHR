'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { dayFirst } from '@solarhr/module-expenses/client';
import { formatMoney, toast, type Tone } from '@solarhr/ui';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export type FloatDetail = All['pettyCash']['floats']['get'];
export type FloatView = All['pettyCash']['floats']['list']['floats'][number];
export type VoucherView = All['pettyCash']['vouchers']['register'][number];
export type ChangeDetail = All['pettyCash']['changes']['get'];
export type ApprovalView = NonNullable<ChangeDetail['approval']>;

/** Turns an API error into words: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('pettyCash.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message
        .replace(/^errors\.pettycash\./, '')
        .replace(/^errors\.expenses\.(?=unreadablePhoto$)/, '');
      if (own !== message && t.has(own as never)) return t(own as never);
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

/** A mutation's failure as a toast. */
export function useFail() {
  const errorText = useErrorText();
  return useCallback(
    (error: unknown) => toast({ title: errorText(error), tone: 'negative' }),
    [errorText],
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
export function usePettyAccess() {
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
      manage: has('pettycash.float.manage'),
      settings: has('pettycash.settings.read'),
      proposeSettings: has('pettycash.settings.manage'),
    };
  }, [me.data]);
}

export const STATUS_TONE: Record<string, Tone> = {
  proposed: 'accent',
  active: 'positive',
  rejected: 'negative',
  draft: 'neutral',
  awaiting_approval: 'accent',
  approved: 'positive',
  posted: 'positive',
  discarded: 'neutral',
  signing: 'accent',
  pending: 'accent',
  withdrawn: 'neutral',
  requested: 'accent',
  received: 'positive',
  called_off: 'neutral',
};

/** A workbook that came back as text, saved to the person's computer. */
export function saveWorkbook(base64: string, fileName: string): void {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(
    new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
