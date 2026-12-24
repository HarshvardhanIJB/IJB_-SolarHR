'use client';

import { TRPCClientError } from '@trpc/client';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import type { Tone } from '@solarhr/ui';
import type { RouterOutputs } from '../org/hooks';

export type WeekView = RouterOutputs['timesheets']['mine']['week'];
export type WeekDay = WeekView['days'][number];
export type WeekProject = WeekView['projects'][number];
export type ProjectRow = RouterOutputs['timesheets']['projects']['list'][number];
export type Productivity = RouterOutputs['timesheets']['reports']['productivity'];
export type SettingsData = RouterOutputs['timesheets']['settings']['get'];
export type TeamWeeks = RouterOutputs['timesheets']['team']['weeks'];

export const STATUS_TONE: Record<string, Tone> = {
  not_started: 'neutral',
  draft: 'neutral',
  submitted: 'accent',
  sent_back: 'warning',
  rejected: 'negative',
  approved: 'positive',
  superseded: 'neutral',
  not_submitted: 'warning',
};

/** Turns an API error into words: server messages are translation keys. */
export function useErrorText() {
  const t = useTranslations('timesheets.errors');
  const x = useTranslations('expenses.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.timesheets\./, '');
      if (own !== message && t.has(own as never)) return t(own as never);
      // A project's code, name and dates are kept by the expense register.
      const theirs = message.replace(/^errors\.expenses\./, '').replace(/\./g, '_');
      if (theirs !== message && x.has(theirs as never)) return x(theirs as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message === 'errors.core.makerChecker') return t('makerChecker');
      if (message === 'errors.approvals.subjectChecker') return t('subjectChecker');
      return t('generic');
    },
    [t, x],
  );
}

/** "Mon 7 Dec" from "2026-12-07". The date is a calendar date: it is formatted in UTC. */
export function useDayLabel() {
  const locale = useLocale();
  return useMemo(() => {
    const format = (options: Intl.DateTimeFormatOptions) => {
      const f = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
      return (date: string) => f.format(new Date(`${date}T00:00:00Z`));
    };
    return {
      short: format({ weekday: 'short', day: 'numeric' }),
      long: format({ weekday: 'long', day: 'numeric', month: 'long' }),
      date: format({ day: 'numeric', month: 'short', year: 'numeric' }),
      weekday: format({ weekday: 'narrow' }),
    };
  }, [locale]);
}
