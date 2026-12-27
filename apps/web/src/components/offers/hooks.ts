'use client';

import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import { formatMoney } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { AppRouter } from '../../server/routers/_app';

export { useCan } from '../org/hooks';
export { useOrgToday } from '../org-today';

export type OfferOutputs = inferRouterOutputs<AppRouter>['offers'];
export type OfferInputs = inferRouterInputs<AppRouter>['offers'];
export type OfferView = OfferOutputs['byId'];
export type OfferVersion = OfferView['versions'][number];
export type OfferEvent = OfferView['events'][number];
export type Workspace = OfferOutputs['draft']['workspace'];
export type Evaluation = OfferOutputs['draft']['evaluate'];
export type DraftView = NonNullable<OfferOutputs['draft']['load']>;
export type OfferListRow = OfferOutputs['list'][number];
export type CandidateOffer = OfferOutputs['candidate']['get'];
export type Proposal = OfferInputs['draft']['evaluate']['proposal'];
export type WordingDraft = OfferOutputs['wording']['load'];
export type WordingBlock = WordingDraft['blocks'][number];
export type Figure = WordingDraft['figures'][number];

export const OFFER_PATHS = {
  list: '/staff/hiring/offers',
  workspace: (applicationId: string) => `/staff/hiring/offers/${applicationId}`,
  candidate: (offerId: string) => `/candidate/offers/${offerId}`,
} as const;

export const stateTone = {
  draft: 'neutral',
  pending_approval: 'warning',
  rejected: 'negative',
  approved: 'accent',
  sent: 'accent',
  revision_requested: 'warning',
  accepted: 'positive',
  declined: 'negative',
  expired: 'neutral',
  withdrawal_pending: 'warning',
  withdrawn: 'neutral',
  did_not_join: 'neutral',
} as const;

/** Turns an API error into a translated message (server messages are translation keys). */
export function useOffersError() {
  const t = useTranslations('offers.errors');
  const to = useTranslations('hiring.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      // The module's own refusals are `errors.offers.*`; another module's keep their prefix.
      const key = message.replace(/^errors\.(offers\.)?/, '');
      if (key && key !== message) {
        if (t.has(key as never)) return t(key as never);
        if (to.has(key as never)) return to(key as never);
      }
      return t('generic');
    },
    [t, to],
  );
}

/** The words the shared approval card says about an offer (it speaks of requisitions by default). */
export function useApprovalTexts() {
  const t = useTranslations('offers.approval');
  return {
    makerCannotApprove: t('makerCannotApprove'),
    rejectTitle: t('rejectTitle'),
    rejectBody: t('rejectBody'),
    sendBackTitle: t('sendBackTitle'),
    sendBackBody: t('sendBackBody'),
  };
}

/** Rupees from a paise string (the transport carries money as text). */
export function rupees(paise: string | null | undefined): string {
  if (paise === null || paise === undefined || paise === '') return '—';
  return formatMoney(BigInt(paise), { paise: 'auto' });
}

/** A translator that accepts any key and values (for keys built from server data). */
export type LooseT = {
  (key: string, values?: Record<string, string | number>): string;
  has: (key: string) => boolean;
};
export const loose = (t: unknown): LooseT => t as LooseT;

/** Basis points as a signed percent with one decimal: 1666 → "+16.7%". */
export function percentText(bp: number): string {
  const sign = bp > 0 ? '+' : bp < 0 ? '−' : '';
  const abs = Math.abs(bp);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100)
    .padStart(2, '0')
    .slice(0, 1)}%`;
}
