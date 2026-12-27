'use client';

import { DatePicker, formatDate, toast } from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { useCallback } from 'react';
import { useErrorText, useNs, type T } from '../records/shared';

/* Pieces the offboarding screens share (WP-54). */

export const stageTone = {
  proposed: 'accent',
  pending: 'warning',
  sent_back: 'warning',
  approved: 'accent',
  left: 'positive',
  withdrawn: 'neutral',
  rejected: 'neutral',
  dismissed: 'neutral',
  reinstated: 'neutral',
  set_aside: 'warning',
} as const;

export const itemTone = {
  pending: 'warning',
  cleared: 'positive',
  not_cleared: 'negative',
} as const;

export const deadlineTone = {
  due: 'neutral',
  due_today: 'warning',
  overdue: 'negative',
  paid_on_time: 'positive',
  paid_late: 'warning',
  none: 'neutral',
} as const;

export const day = (iso: string) => formatDate(iso, 'en-IN');

/** The days a refusal says nothing is on record for, when it carries them. */
const unknownDaysOf = (error: unknown): string[] | null =>
  (error instanceof TRPCClientError &&
    (error.data as { unknownDays?: string[] } | undefined)?.unknownDays) ||
  null;

/** A refusal from the server in words: offboarding's own, then the shared record errors. */
export function useExitError() {
  const t = useNs('offboarding.errors');
  const fallback = useErrorText();
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : String(error);
      const code = /^errors\.offboarding\.(\w+)$/.exec(message)?.[1];
      const days = unknownDaysOf(error);
      if (code && t.has(code))
        return days
          ? `${t(code)} ${t('unknownDays', { days: days.map(day).join(', ') })}`
          : t(code);
      return fallback(error);
    },
    [t, fallback],
  );
}

export function useExitFail() {
  const text = useExitError();
  return useCallback((error: unknown) => toast({ title: text(error), tone: 'negative' }), [text]);
}

/** The words of a refusal code the server sent as data (a block, a settlement problem). */
export function blockText(t: T, code: string | null): string | null {
  if (!code) return null;
  const key = code.replace(/^errors\.\w+\./, '');
  return t.has(key) ? t(key) : t('generic');
}

/**
 * A date field of the offboarding screens: the design system's picker (day first), with "today"
 * the organisation's date the server sent, never the browser's. It takes its name from the `Field`
 * around it: a label of its own would replace the date the button shows.
 */
export function ExitDate({
  value,
  onChange,
  today,
  min,
  testId,
}: {
  value: string;
  onChange: (value: string) => void;
  today: string;
  min?: string | undefined;
  testId?: string;
}) {
  return (
    <div data-testid={testId}>
      <DatePicker
        value={value || null}
        onValueChange={(v) => onChange(v ?? '')}
        today={today}
        {...(min ? { min } : {})}
      />
    </div>
  );
}
