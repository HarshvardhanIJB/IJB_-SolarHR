'use client';

import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { AppRouter } from '../../server/routers/_app';

export { useCan } from '../org/hooks';

export type OnboardingOutputs = inferRouterOutputs<AppRouter>['onboarding'];
export type OnboardingInputs = inferRouterInputs<AppRouter>['onboarding'];
export type CandidateCase = NonNullable<OnboardingOutputs['candidate']['case']>;
export type SectionView = OnboardingOutputs['candidate']['section'];
export type DeskCase = OnboardingOutputs['case'];
export type DeskItem = DeskCase['items'][number];
export type DeskItemDetail = OnboardingOutputs['item'];
export type QueueRow = OnboardingOutputs['list']['cases'][number];
export type Configuration = OnboardingOutputs['settings']['get'];
export type StepKey = CandidateCase['steps'][number]['key'];
export type ItemStatus = CandidateCase['steps'][number]['items'][number]['status'];

export const ONBOARDING_PATHS = {
  candidate: '/candidate/onboarding',
  step: (step: string) => `/candidate/onboarding?step=${step}`,
  queue: '/staff/hiring/onboarding',
  case: (caseId: string) => `/staff/hiring/onboarding/${caseId}`,
  assist: (caseId: string) => `/staff/hiring/onboarding/${caseId}/assist`,
  settings: '/staff/hiring/onboarding/settings',
} as const;

export const itemTone = {
  not_started: 'neutral',
  in_progress: 'accent',
  submitted: 'accent',
  accepted: 'positive',
  rejected: 'negative',
  to_follow: 'warning',
} as const;

export const caseTone = {
  open: 'neutral',
  in_review: 'accent',
  verified: 'positive',
  cancelled: 'neutral',
} as const;

/** A translator that accepts any key and values (for keys built from server data). */
export type LooseT = {
  (key: string, values?: Record<string, string | number>): string;
  has: (key: string) => boolean;
};
export const loose = (t: unknown): LooseT => t as LooseT;

/**
 * The translator of one `onboarding.<namespace>` group. Keys are checked by a test that reads the
 * sources (`messages.test.ts`), not by the compiler, because the typed key union of every screen
 * together is too large for the compiler to hold.
 */
export function useT(namespace: string): LooseT {
  return loose(useTranslations(`onboarding.${namespace}` as never));
}

/** Turns an API error into a translated message (server messages are translation keys). */
export function useOnboardingError() {
  const t = useT('errors');
  const tp = loose(useTranslations('people.errors'));
  const td = loose(useTranslations('documents.errors'));
  const ta = loose(useTranslations('hiring.errors'));
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      if (!message.startsWith('errors.')) return t('generic');
      const key = message.replace(/^errors\./, '');
      const tries: [LooseT, string][] = [
        [t, key.replace(/^onboarding\./, '')],
        [t, key],
        [tp, key.replace(/^people\./, '')],
        [td, key.replace(/^documents\./, '')],
        [ta, key.replace(/^hiring\./, '')],
      ];
      for (const [tr, k] of tries) if (tr.has(k)) return tr(k);
      return t('generic');
    },
    [t, tp, td, ta],
  );
}

/** The code of a failed call (`errors.onboarding.incomplete`), or an empty string. */
export const errorCode = (error: unknown): string =>
  error instanceof TRPCClientError ? String(error.message) : '';

/** Paise text to rupees (the transport carries money as text). */
export function toPaise(rupees: string): string | null {
  const clean = rupees.replace(/[,\s₹]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole = '0', frac = ''] = clean.split('.');
  return `${BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2))}`;
}
export function fromPaise(paise: string | null | undefined): string {
  if (!paise) return '';
  const n = BigInt(paise);
  const whole = n / 100n;
  const frac = n % 100n;
  return frac === 0n ? whole.toString() : `${whole}.${frac.toString().padStart(2, '0')}`;
}
