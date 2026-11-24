'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { formatMoney } from '@solarhr/ui';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';
import { useErrorText as useRunErrorText } from '../payroll-run/hooks';

export { useMonthLabel, usePeriodLabel } from '../payroll-run/hooks';
export type RouterOutputs = All;
export type SlipView = All['payrollOutputs']['slips']['open'];
export type MySlip = All['payrollOutputs']['slips']['mine'][number];
export type RunSlip = All['payrollOutputs']['slips']['forRun'][number];
export type RegisterView = All['payrollOutputs']['register']['get'];
export type BankFile = All['payrollOutputs']['bank']['files'][number];
export type PaymentRow = All['payrollOutputs']['payments']['list'][number];
export type Settlement = All['payrollOutputs']['payments']['settlement'];
export type JournalView = All['payrollOutputs']['journal']['get'];
export type CostReport = All['payrollOutputs']['cost']['report'];
export type LayoutRow = All['payrollOutputs']['layouts']['list'][number];
export type MappingRow = All['payrollOutputs']['mapping']['list'][number];

/** Turns an API error into words: server messages are translation keys. Falls back to the payroll run's words. */
export function useErrorText() {
  const t = useTranslations('payrollOutputs.errors');
  const runText = useRunErrorText();
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.payrollOutputs\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message === 'errors.core.makerChecker') return t('makerCannotRelease');
      return runText(error);
    },
    [t, runText],
  );
}

/** What the signed-in user may do here. The server applies permission and scope again on every call. */
export function useOutputsAccess() {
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
      own: has('payroll.payslip.own'),
      slips: has('payroll.payslip.read'),
      regenerate: has('payroll.payslip.regenerate'),
      register: has('payroll.register.read'),
      bankRead: has('payroll.bankfile.read'),
      generate: has('payroll.bankfile.generate'),
      release: has('payroll.bankfile.release'),
      download: has('payroll.bankfile.download'),
      record: has('payroll.payment.record'),
      layouts: has('payroll.layout.manage'),
      journal: has('payroll.journal.read'),
      mapping: has('payroll.mapping.manage'),
      cost: has('payroll.cost.read'),
      pay: has('payroll.run.pay'),
      results: has('payroll.result.read'),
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

/** Saves a workbook that came back as text (base64). */
export function saveBase64(base64: string, fileName: string, mediaType: string): void {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mediaType }));
  saveLink(url, fileName);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A calendar date, day first, the way the printed payslip writes it: "31 Aug 2026". Never shifted by a zone. */
export function useDayLabel() {
  return useCallback(
    (date: string): string =>
      new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(`${date.slice(0, 10)}T00:00:00Z`)),
    [],
  );
}

/** Paise given as text → rupees with Indian digit grouping and always two decimals, so a column reads evenly. */
export function useMoney() {
  return useCallback(
    (paise: string | bigint | null | undefined): string =>
      paise === null || paise === undefined ? '' : formatMoney(BigInt(paise), { paise: 'always' }),
    [],
  );
}
