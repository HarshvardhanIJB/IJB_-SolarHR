'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { RouterOutputs } from '../org/hooks';

export type ReportData = RouterOutputs['reports']['run'];
export type ReportColumn = ReportData['columns'][number];
export type DashboardData = RouterOutputs['reports']['dashboard'];
export type Tile = DashboardData['tiles'][number];
export type Chart = DashboardData['charts'][number];

/** Turns an API error into words: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('reports.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.reports\./, '');
      if (own !== message && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      return t('generic');
    },
    [t],
  );
}

/** The address of a report with its filters: what a dashboard number opens. */
export const reportHref = (id: string, filters: Record<string, string> = {}): string => {
  const query = new URLSearchParams(filters).toString();
  return `/staff/reports/${id}${query ? `?${query}` : ''}`;
};
