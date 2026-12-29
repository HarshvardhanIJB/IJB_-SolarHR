'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { StageKind } from '@solarhr/module-recruitment/client';

export { useCan, type RouterOutputs } from './hooks';

/** Where the pipeline screens live. */
export const PIPELINE_PATHS = {
  candidates: '/staff/hiring/candidates',
  pool: '/staff/hiring/talent-pool',
  settings: '/staff/hiring/pipeline-settings',
  opening: (id: string) => `/staff/hiring/openings/${id}`,
  board: (id: string) => `/staff/hiring/openings/${id}/pipeline`,
  candidate: (id: string, application?: string) =>
    `/staff/hiring/candidates/${id}${application ? `?application=${application}` : ''}`,
} as const;

/** Badge tone per stage kind: status is never colour alone, the label always says it. */
export const kindTone = {
  new: 'neutral',
  // The stages are the normal course of an application: only one on hold is waiting for someone.
  screening: 'neutral',
  interview: 'neutral',
  offer: 'neutral',
  hired: 'positive',
  rejected: 'neutral',
  withdrawn: 'neutral',
  on_hold: 'warning',
} as const satisfies Record<StageKind, 'neutral' | 'warning' | 'positive'>;

/**
 * Turns an API error into a translated message. Server messages are translation keys: this
 * package's own (`errors.pipeline.…`), the recruitment module's (`errors.recruitment.…`), the
 * notification guard's and the organisation module's.
 */
export function usePipelineErrorText() {
  const t = useTranslations('pipeline.errors');
  const th = useTranslations('hiring.errors');
  const to = useTranslations('org.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\./, '');
      if (key && key !== message) {
        const own = key.replace(/^pipeline\./, '');
        if (key.startsWith('pipeline.') && t.has(own as never)) return t(own as never);
        if (t.has(key as never)) return t(key as never);
        if (th.has(key as never)) return th(key as never);
        if (to.has(key as never)) return to(key as never);
      }
      return t('generic');
    },
    [t, th, to],
  );
}

/** Saves a workbook the server returned as base64. */
export function downloadWorkbook(fileName: string, base64: string): void {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
