'use client';

import { formatDate } from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../server/routers/_app';

export type HomeOutputs = inferRouterOutputs<AppRouter>['home'];
export type HomeData = HomeOutputs['get'];
export type TeamData = HomeOutputs['team'];
export type OrganisationData = HomeOutputs['organisation'];

/** Turns an API error into words: server messages are translation keys; anything else is generic. */
export function useHomeErrorText() {
  const t = useTranslations('home.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\./, '').replace(/\./g, '_');
      // Some refusals carry the days they are about: said beside the words, where they are decided.
      const days =
        error instanceof TRPCClientError
          ? (error.data as { unknownDays?: string[] } | undefined)?.unknownDays
          : undefined;
      if (key && t.has(key as never))
        return days
          ? `${t(key as never)} ${t('unknownDays', { days: days.map((d) => formatDate(d, 'en-IN')).join(', ') })}`
          : t(key as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      return t('generic');
    },
    [t],
  );
}

/** A time of day in the organisation's own time zone (the server says which). */
export function formatTimeOfDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(new Date(iso));
}

/** Days in the leave module's thousandths: 2500 -> "2.5". */
export function formatDays(milli: number): string {
  const days = milli / 1000;
  return Number.isInteger(days) ? String(days) : days.toFixed(1).replace(/\.0$/, '');
}
