'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { RouterOutputs as All } from '../org/hooks';

export type RouterOutputs = All;
export type CaseRow = All['helpdesk']['cases']['mine'][number];
export type CaseDetail = All['helpdesk']['cases']['get'];
export type CategoryView = All['helpdesk']['categories']['list'][number];
export type FaqView = All['helpdesk']['faq']['list'][number];
export type MatterSummary = All['helpdesk']['confidential']['matters']['list'][number];
export type MatterDetail = All['helpdesk']['confidential']['matters']['get'];
export type CommitteeView = All['helpdesk']['confidential']['committee']['list'][number];

export const PRIORITY_LIST = ['low', 'normal', 'high', 'urgent'] as const;

/**
 * Turns an API error into words: server messages are translation keys (`errors.confidential.notFound`
 * becomes `confidential_notFound`). A matter that is not the caller's is "not found" and says no more.
 */
export function useErrorText() {
  const t = useTranslations('helpdesk.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\./, '').replace(/\./g, '_');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.makerChecker') return t('makerChecker');
      if (message === 'errors.approvals.subjectChecker') return t('subjectChecker');
      return t('generic');
    },
    [t],
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "30 Sep 2026" from "2026-09-30": day first, never through a Date (no time zone can shift it). */
export function dayFirst(date: string | null | undefined): string {
  if (!date) return '—';
  const [y, m, d] = date.slice(0, 10).split('-');
  const month = MONTHS[Number(m) - 1];
  return y && m && d && month ? `${Number(d)} ${month} ${y}` : date;
}

/** "2 Dec 2026, 10:42" in the organisation's own zone (the instant comes from the server). */
export function whenText(iso: string, timeZone = 'Asia/Kolkata'): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')} ${get('month')} ${get('year')}, ${get('hour')}:${get('minute')}`;
}

/** "3 h 20 min" from minutes (negative means past the target). */
export function minutesText(minutes: number): string {
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h >= 48) return `${Math.round(h / 24)} d`;
  return h > 0 ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}
