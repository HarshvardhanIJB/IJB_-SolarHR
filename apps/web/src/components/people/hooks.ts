'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { RouterOutputs as All } from '../org/hooks';

export { todayISO, useCan, useLookups } from '../org/hooks';
export type RouterOutputs = All;
export type DirectoryRow = All['people']['directory']['list'][number];
export type Profile = All['people']['profile']['get'];
export type FullProfile = Extract<Profile, { level: 'full' }>;
export type IdentifiersOverview = All['people']['identifiers']['list'];
export type BankOverview = All['people']['bank']['list'];
export type TimelineEntry = All['people']['profile']['timeline'][number];

/** Turns an API error into a translated message: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('people.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\./, '').replace(/^people\./, '');
      if (key && key !== message && t.has(key as never)) return t(key as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      return t('generic');
    },
    [t],
  );
}

/** Full name pieces for display: `Given Family` is kept as the person row has it. */
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');

/** A translator for a namespace chosen at run time (sections that share one form shell). */
export function useLooseT(namespace: string) {
  const t = useTranslations(namespace as 'people.family');
  return useCallback(
    (key: string, values?: Record<string, string | number>) => t(key as never, values as never),
    [t],
  );
}
