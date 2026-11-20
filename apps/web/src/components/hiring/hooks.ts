'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

export { todayISO, useCan, useLookups, type RouterOutputs } from '../org/hooks';

/**
 * Turns an API error into a translated message. Server messages are translation keys
 * (`errors.recruitment.…` from this module, `errors.org.…` from the organisation module).
 */
export function useHiringErrorText() {
  const t = useTranslations('hiring.errors');
  const to = useTranslations('org.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\./, '');
      if (key && key !== message) {
        if (t.has(key as never)) return t(key as never);
        if (to.has(key as never)) return to(key as never);
      }
      return t('generic');
    },
    [t, to],
  );
}

export const requisitionTone = {
  draft: 'neutral',
  submitted: 'accent',
  approved: 'positive',
  rejected: 'negative',
  on_hold: 'warning',
  cancelled: 'neutral',
  filled: 'positive',
  closed: 'neutral',
} as const;

export const openingTone = {
  draft: 'neutral',
  published: 'positive',
  unpublished: 'warning',
  closed: 'neutral',
} as const;

/** Where the hiring screens live. */
export const SECTION_PATHS = {
  requisitions: '/staff/hiring/requisitions',
  openings: '/staff/hiring/openings',
  jd: '/staff/hiring/job-descriptions',
  sources: '/staff/hiring/sources',
} as const;
