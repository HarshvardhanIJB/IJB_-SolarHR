'use client';

import { TRPCClientError } from '@trpc/client';
import type { Tone } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { RouterOutputs as All } from '../org/hooks';

export type OpeningOverview = All['openingPay']['overview'];
export type OpeningPersonRow = OpeningOverview['people'][number];
export type OpeningImport = OpeningOverview['imports'][number];
export type OpeningUpload = All['openingPay']['upload'];
export type OpeningReview = All['openingPay']['batch'];
export type OpeningRecord = All['openingPay']['person'];
export type OpeningMonthRow = OpeningRecord['versions'][number]['months'][number];

export const STATE_TONE: Record<OpeningPersonRow['state'], Tone> = {
  missing: 'negative',
  gap: 'warning',
  confirm: 'warning',
  waiting: 'accent',
  approved: 'positive',
  no_earlier_pay: 'positive',
  not_needed: 'neutral',
};

export const STATUS_TONE: Record<OpeningImport['status'], Tone> = {
  dry_run_errors: 'negative',
  dry_run_clean: 'accent',
  awaiting_approval: 'warning',
  committed: 'positive',
  rejected: 'neutral',
};

/** Turns an API error into words: server messages are translation keys (`errors.openingPay.x`). */
export function useOpeningError() {
  const t = useTranslations('openingPay.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.openingPay\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message.startsWith('errors.excel.')) return t('file');
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      return t('generic');
    },
    [t],
  );
}
