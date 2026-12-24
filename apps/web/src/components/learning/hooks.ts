'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

type Learning = All['learning'];
export type MyLearning = Learning['mine'];
export type AssignmentView = MyLearning['assignments'][number];
export type SkillRecord = MyLearning['skills'][number];
export type CertificationRecord = MyLearning['certifications'][number];
export type SessionSummary = MyLearning['sessions'][number];
export type SessionDetail = Learning['sessions']['get'];
export type CourseView = Learning['catalogue']['course'];
export type CatalogueEntry = Learning['catalogue']['list'][number];
export type TrackingRow = Learning['assignments']['tracking']['rows'][number];
export type ExpiryRow = Learning['record']['expiry']['rows'][number];
export type RuleView = Learning['setup']['rules'][number];
export type SetupOptions = Learning['setup']['options'];

/**
 * Turns an API error into words: server messages are translation keys (`errors.learning.sessionFull`
 * becomes `learning_sessionFull`).
 */
export function useErrorText() {
  const t = useTranslations('learning.errors');
  return useCallback(
    (error: unknown): string => {
      const message =
        error instanceof TRPCClientError || error instanceof Error ? String(error.message) : '';
      const own = message.replace(/^errors\./, '').replace(/\./g, '_');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      return t('generic');
    },
    [t],
  );
}

/** Everything the module reads, after any change: the lists and the home depend on each other. */
export function useRefresh() {
  const utils = trpc.useUtils();
  return useCallback(
    () => Promise.all([utils.learning.invalidate(), utils.home.invalidate()]),
    [utils],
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

/** Saves a workbook the server sent as text. */
export function downloadBase64(fileName: string, base64: string): void {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(
    new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** Opens a short-lived file link in a new tab. */
export function openLink(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.click();
}
