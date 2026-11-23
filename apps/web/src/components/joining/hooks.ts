'use client';

import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { AppRouter } from '../../server/routers/_app';

export { useCan } from '../org/hooks';

export type JoiningOutputs = inferRouterOutputs<AppRouter>['joining'];
export type JoiningInputs = inferRouterInputs<AppRouter>['joining'];
export type JoinerRow = JoiningOutputs['list']['joiners'][number];
export type JoiningRecord = JoiningOutputs['get'];
export type TaskItem = JoiningRecord['tasks'][number];
export type PolicyItem = JoiningRecord['policies'][number];
export type MyTaskItem = JoiningOutputs['task']['mine']['tasks'][number];
export type TrackerRow = JoiningOutputs['policy']['tracker']['rows'][number];
export type LibraryRow = JoiningOutputs['policy']['library']['policies'][number];
export type Configuration = JoiningOutputs['settings']['get'];
export type TemplateRow = Configuration['taskTemplates'][number];
export type Welcome = JoiningOutputs['me']['welcome'];
export type ProbationItem = JoiningOutputs['probation']['tracker']['items'][number];
export type ProbationRecord = JoiningOutputs['probation']['record'];

export const JOINING_PATHS = {
  joiners: '/staff/joining',
  joiner: (id: string) => `/staff/joining/${id}`,
  tasks: '/staff/joining/tasks',
  policies: '/staff/joining/policies',
  settings: '/staff/joining/settings',
  probation: '/staff/people/probation',
  probationRecord: (employmentId: string) => `/staff/people/probation/${employmentId}`,
  welcome: '/staff/welcome',
  candidateWelcome: '/candidate/welcome',
} as const;

export const statusTone = {
  preparing: 'accent',
  joined: 'positive',
  did_not_join: 'neutral',
} as const;

export const stateTone = {
  on_track: 'neutral',
  ending_soon: 'warning',
  due: 'warning',
  overdue: 'negative',
  confirmed: 'positive',
  not_confirmed: 'neutral',
} as const;

/** A translator that accepts any key and values (for keys built from server data). */
export type LooseT = {
  (key: string, values?: Record<string, string | number>): string;
  has: (key: string) => boolean;
};
export const loose = (t: unknown): LooseT => t as LooseT;

/**
 * The translator of one `joining.<namespace>` group. Keys are checked by a test that reads the
 * sources (`messages.test.ts`), not by the compiler, because the typed key union of every screen
 * together is too large for the compiler to hold.
 */
export function useT(namespace: string): LooseT {
  return loose(useTranslations(`joining.${namespace}` as never));
}

/** Turns an API error into a translated message (server messages are translation keys). */
export function useJoiningError() {
  const t = useT('errors');
  const td = loose(useTranslations('documents.errors'));
  const ta = loose(useTranslations('hiring.errors'));
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      if (!message.startsWith('errors.')) return t('generic');
      const key = message.replace(/^errors\./, '');
      const tries: [LooseT, string][] = [
        [t, key.replace(/^joining\./, '')],
        [t, key.replace(/\./g, '_')],
        [td, key.replace(/^documents\./, '')],
        [ta, key.replace(/^hiring\./, '')],
      ];
      for (const [tr, k] of tries) if (tr.has(k)) return tr(k);
      return t('generic');
    },
    [t, td, ta],
  );
}

/** The `HH:MM` of a time with the seconds cut off. */
export const clock = (time: string | null | undefined): string => (time ? time.slice(0, 5) : '');
