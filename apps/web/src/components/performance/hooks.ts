'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { formatGoalValue, type GoalUnit } from '@solarhr/module-performance/client';
import type { RouterOutputs as All } from '../org/hooks';

export type RouterOutputs = All;
export type GoalView = All['performance']['goals']['list'][number];
export type GoalDetail = All['performance']['goals']['get'];
export type GoalChangeView = All['performance']['goals']['change'];
export type AlignmentNode = All['performance']['goals']['tree'][number];
export type CycleView = All['performance']['cycles']['get'];
export type ReviewView = NonNullable<All['performance']['reviews']['get']>;
export type MyReviewData = All['performance']['reviews']['mine'];
export type TeamReviews = All['performance']['reviews']['team'];
export type PeerRequest = All['performance']['reviews']['peers']['list'][number];
export type CalibrationView = All['performance']['calibration']['view'];
export type FeedbackView = All['performance']['feedback']['mine']['received'][number];
export type OneOnOneView = All['performance']['oneOnOnes']['list'][number];

/** Turns an API error into words: server messages are translation keys (`errors.performance.x.y` → `x_y`). */
export function useErrorText() {
  const t = useTranslations('performance.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.performance\./, '').replace(/\./g, '_');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message === 'errors.core.makerChecker') return t('makerChecker');
      if (message === 'errors.approvals.subjectChecker') return t('subjectChecker');
      return t('generic');
    },
    [t],
  );
}

/** "30 Sep 2026" from "2026-09-30": day first, never through a Date (no time zone can shift it). */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dayFirst(date: string | null | undefined): string {
  if (!date) return '—';
  const [y, m, d] = date.slice(0, 10).split('-');
  const month = MONTHS[Number(m) - 1];
  return y && m && d && month ? `${Number(d)} ${month} ${y}` : date;
}

export function useDay() {
  return useCallback((date: string | null | undefined) => dayFirst(date), []);
}

/** A goal value for display ("42%", "1,20,000", "₹50,00,000"). */
export function useGoalValue() {
  return useCallback((unit: GoalUnit, stored: string) => formatGoalValue(unit, stored), []);
}
