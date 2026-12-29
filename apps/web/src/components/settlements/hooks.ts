'use client';

import { TRPCClientError } from '@trpc/client';
import { formatMoney } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export type SettlementList = All['settlements']['settlement']['list'];
export type SettlementListRow = SettlementList['rows'][number];
export type SettlementView = All['settlements']['settlement']['get'];
export type BonusRunList = All['settlements']['bonus']['list'];
export type BonusRunView = All['settlements']['bonus']['get'];
export type GratuityOverview = All['settlements']['gratuity']['overview'];

/** A settlement's figures as the transport carries them (amounts are paise in text). */
export interface WireBlock {
  title: string;
  params?: Record<string, string>;
  steps: { depth: number; text: string; value: string }[];
}
export interface WireLine {
  code: string;
  section: string;
  effect: 'earning' | 'deduction' | 'employer';
  labelKey: string;
  labelParams?: Record<string, string>;
  amount: string;
  requested?: string;
  explain: WireBlock[];
}
export interface WireResult {
  status: 'ok' | 'blocked';
  lastWorkingDay: string;
  reason: string;
  service: { completedYears: number; extraMonths: number; extraDays: number };
  lines: WireLine[];
  heldSalary: { periodFrom: string; net: string }[];
  encashment: { code: string; label: string; balanceDays: string; days: string; amount: string }[];
  notice: {
    requiredDays: number;
    servedDays: number;
    shortfallDays: number;
    treatment: 'none' | 'pay' | 'recover';
    amount: string;
  };
  gratuity: {
    eligible: boolean;
    serviceYears: string;
    countableYears: string;
    amount: string;
    ceilingReached: boolean;
  } | null;
  bonus: {
    eligible: boolean;
    exclusion: string | null;
    bonus: string;
    exGratia: string;
    rateApplied: string;
    daysWorked: string;
  } | null;
  totals: {
    gross: string;
    deductions: string;
    paidNow: string;
    heldSalary: string;
    payable: string;
    recoverable: string;
    net: string;
    employerContributions: string;
  };
  issues: {
    code: string;
    severity: 'info' | 'warning' | 'blocking';
    params: Record<string, string>;
  }[];
}
export interface WireFigures {
  result: WireResult | null;
  sources: { key: string; label: string }[];
  problems: string[];
  /** Instalments and premiums of a brought-in leaving month, not taken. */
  leftOut?: { label: string; amount: string }[];
  recoveries: { id: string; label: string; type: string; amount: string }[];
  /** Lines of the asset register's approved exit clearance, by clearance line id (WP-54). */
  assetRecoveries?: { id: string; label: string; amount: string }[];
  amountDue?: string;
  /** Extra work settled by adjustment and closed by hand. */
  handClosed?: { id: string; text: string; amount: string | null }[];
  receipts?: { receivedOn: string; reference: string; amount: string }[];
  lateRecoveries?: {
    id: string;
    label: string;
    approvedOn: string;
    amount: string;
    recorded: boolean;
  }[];
}

/** Turns an API error into a translated message: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('settlements.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.settlements\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message === 'errors.core.makerChecker') return t('makerChecker');
      if (message.startsWith('errors.payrollRun.')) return t('payroll');
      return t('generic');
    },
    [t],
  );
}

/** What the signed-in user may do here. The server applies scope and permission again on every call. */
export function useSettlementAccess() {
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
      read: has('settlements.settlement.read'),
      figures: has('settlements.settlement.figures'),
      open: has('settlements.settlement.open'),
      prepare: has('settlements.settlement.prepare'),
      bonusRead: has('settlements.bonus.read'),
      bonusPrepare: has('settlements.bonus.prepare'),
      gratuityRead: has('settlements.gratuity.read'),
      gratuityAccrue: has('settlements.gratuity.accrue'),
    };
  }, [me.data, me.isSuccess]);
}

/** Paise given as text → money with Indian digit grouping (the transport carries no bigint). */
export function useMoney() {
  return useCallback(
    (paise: string | null | undefined): string =>
      paise === null || paise === undefined || paise === '' ? '' : formatMoney(BigInt(paise)),
    [],
  );
}

/**
 * Dates are day-first, as on every other screen (the design system's `formatDate` uses the same
 * locale): "18 Sep 2026", never "Sep 18, 2026".
 */
export const DATE_LOCALE = 'en-IN';

/** "18 Sep 2026" for a calendar date, never shifted by a zone. */
export function useDayLabel() {
  const locale = DATE_LOCALE;
  return useCallback(
    (date: string | null | undefined): string =>
      date
        ? new Intl.DateTimeFormat(locale, {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            timeZone: 'UTC',
          }).format(new Date(`${date}T00:00:00Z`))
        : '',
    [locale],
  );
}

/** "Sep 2026" (or "September 2026") for a calendar date's month. */
export function useMonthLabel() {
  const locale = DATE_LOCALE;
  return useCallback(
    (date: string, long = false): string =>
      new Intl.DateTimeFormat(locale, {
        month: long ? 'long' : 'short',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(`${date}T00:00:00Z`)),
    [locale],
  );
}

/** Parses rupees typed by a person ("25,000.50") into paise text, or null. */
export function rupeesToPaise(input: string): string | null {
  const text = input.replace(/[,\s₹]/g, '');
  const m = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const paise = BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
  return paise > 0n ? paise.toString() : null;
}

export const STATUS_TONE = {
  draft: 'neutral',
  verifying: 'accent',
  verified: 'accent',
  approved: 'accent',
  paid: 'positive',
  cancelled: 'neutral',
} as const;

export const DEADLINE_TONE = {
  due: 'neutral',
  due_today: 'warning',
  overdue: 'negative',
  paid_on_time: 'positive',
  paid_late: 'warning',
  none: 'neutral',
} as const;

export const BONUS_TONE = {
  draft: 'neutral',
  approving: 'accent',
  approved: 'accent',
  paid: 'positive',
  cancelled: 'neutral',
} as const;

/** The reasons an employment ends (same list as the calculator's; the messages test checks it). */
export const REASONS = [
  'resignation',
  'termination',
  'retrenchment',
  'dismissal',
  'retirement',
  'end_of_contract',
  'death',
  'disablement',
  'abandonment',
] as const;
export type Reason = (typeof REASONS)[number];
