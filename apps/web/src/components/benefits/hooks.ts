'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { formatMoney, type Tone } from '@solarhr/ui';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export type MyOverview = All['benefits']['mine']['overview'];
export type MyPolicy = MyOverview['policies'][number];
export type ClaimRow = All['benefits']['claims']['list'][number];
export type MemberRow = All['benefits']['members']['list'][number];
export type EnrolmentRow = All['benefits']['enrolments']['list'][number];
export type EnrolmentDetail = All['benefits']['enrolments']['get'];
export type PolicyRow = All['benefits']['policies']['list'][number];
export type PolicyDetail = All['benefits']['policies']['get'];

/** Turns an API error into words: server messages are translation keys (`errors.benefits.x.y`). */
export function useBenefitError() {
  const t = useTranslations('benefits.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.benefits\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      return t('generic');
    },
    [t],
  );
}

export function useMoney() {
  return useCallback(
    (paise: string | bigint | null | undefined): string =>
      paise === null || paise === undefined ? '—' : formatMoney(BigInt(paise)),
    [],
  );
}

const DAY = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "30 Sep 2026" from "2026-09-30": read as a calendar date, never as the browser's day. */
export function dayText(date: string | null | undefined): string {
  return date ? DAY.format(new Date(`${date}T00:00:00Z`)) : '—';
}

/** What the signed-in user may do here. The server applies permission and scope again on every call. */
export function useBenefitAccess() {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  return useMemo(() => {
    const grants = me.data?.grants ?? [];
    const has = (permission: string) =>
      grants.some(
        (g) =>
          g.permission === '*' ||
          g.permission === permission ||
          (g.permission.endsWith('.*') && permission.startsWith(g.permission.slice(0, -1))),
      );
    return {
      ready: me.isSuccess,
      own: has('benefits.self.manage'),
      policyRead: has('benefits.policy.read'),
      policyManage: has('benefits.policy.manage'),
      enrolmentRead: has('benefits.enrolment.read'),
      manage: has('benefits.enrolment.manage'),
      claimRead: has('benefits.claim.read'),
      claimManage: has('benefits.claim.manage'),
      exports: has('benefits.insurer.export'),
    };
  }, [me.data, me.isSuccess]);
}

export const ENROLMENT_TONE: Record<string, Tone> = {
  pending: 'accent',
  sent_back: 'warning',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
};

export const CLAIM_TONE: Record<string, Tone> = {
  intimated: 'neutral',
  submitted: 'accent',
  query: 'warning',
  approved: 'positive',
  settled: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
};

export const MEMBER_TONE: Record<string, Tone> = {
  covered: 'positive',
  ending: 'warning',
  ended: 'neutral',
  never: 'neutral',
};
