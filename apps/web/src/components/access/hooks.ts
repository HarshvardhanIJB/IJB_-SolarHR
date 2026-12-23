'use client';

import { TRPCClientError } from '@trpc/client';
import type { inferRouterOutputs } from '@trpc/server';
import { formatDate } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { AppRouter } from '../../server/routers/_app';

export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type AccessRow = RouterOutputs['access']['people']['list'][number];
export type AccessRecordData = RouterOutputs['access']['people']['get'];
export type ChangeData = RouterOutputs['access']['changes']['get'];
export type Issued = RouterOutputs['access']['logins']['invite'];

/** Words for a server error: the access module's own, then the general ones. */
export function useAccessError() {
  const t = useTranslations('access.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.access\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message === 'errors.approvals.notAssigned') return t('notEligible');
      return t('generic');
    },
    [t],
  );
}

/** A day and time, e.g. "23 Dec 2026, 10:42". */
export function when(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = typeof value === 'string' ? new Date(value) : value;
  const time = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit' }).format(d);
  return `${formatDate(d)}, ${time}`;
}

/** The full address of an invitation link (`/staff/invitation#token`) on this site. */
export function absoluteLink(path: string): string {
  if (typeof window === 'undefined') return path;
  return new URL(path, window.location.origin).toString();
}
