'use client';

import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import { formatMoney } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import type { AppRouter } from '../../server/routers/_app';

import { trpc } from '../../trpc/client';

export { useCan } from '../org/hooks';

export type CompOutputs = inferRouterOutputs<AppRouter>['compensation'];
export type CompInputs = inferRouterInputs<AppRouter>['compensation'];
export type PolicyMatrix = CompOutputs['policy']['matrix'];
export type ComponentRow = CompOutputs['components']['list'][number];
export type StructureRow = CompOutputs['structures']['list'][number];
export type StructureDetail = CompOutputs['structures']['get'];
export type VersionDetail = CompOutputs['structures']['version'];
export type Report = CompOutputs['structures']['check'];
export type Preview = CompOutputs['structures']['preview'];
export type PayOverview = CompOutputs['pay']['overview'];
export type AssignmentRow = CompOutputs['pay']['list'][number];
export type ContributionOverview = CompOutputs['contributions']['overview'];
export type ExceptionRow = CompOutputs['exceptions']['list'][number];

/** Turns an API error into a translated message (server messages are translation keys). */
export function useCompError() {
  const t = useTranslations('compensation.errors');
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

/** Rupees from a paise string (the transport carries money as text). */
export function rupees(paise: string | null | undefined): string {
  if (paise === null || paise === undefined || paise === '') return '—';
  return formatMoney(BigInt(paise), { paise: 'auto' });
}

export const STATUS_TONE = {
  draft: 'neutral',
  pending: 'warning',
  active: 'positive',
  superseded: 'neutral',
  rejected: 'negative',
  withdrawn: 'neutral',
} as const;

export const SECTION_PATHS = {
  structures: '/staff/compensation/structures',
  components: '/staff/compensation/components',
  policy: '/staff/compensation/policy',
  assignments: '/staff/compensation/assignments',
  exceptions: '/staff/compensation/exceptions',
} as const;

/** The rules studio pages that own the grade policy packs (edits are drafts there). */
export const studioPath = (packKey: string) => `/staff/settings/rules/${packKey}`;
export const studioUploadPath = (packKey: string) => `/staff/settings/rules/${packKey}/upload`;

/** A translator that accepts any key and values (for keys built from server data). */
export type LooseT = {
  (key: string, values?: Record<string, string | number>): string;
  has: (key: string) => boolean;
};
export const loose = (t: unknown): LooseT => t as LooseT;

/**
 * The organisation's date from the server (undefined while it loads). Screens never derive
 * "today" from the browser's clock: see `compensation.today` in the router.
 */
export function useOrgToday(): string | undefined {
  return trpc.compensation.today.useQuery(undefined, { staleTime: Infinity, retry: false }).data;
}

/**
 * A date field that starts on the organisation's date and then belongs to the user: the value is
 * null until the server's date has arrived (the server and the first browser render agree on
 * that), and stays whatever the user picks, including cleared.
 */
export function useDefaultDate(): [string | null, (date: string | null) => void] {
  const today = useOrgToday();
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  return [picked === undefined ? (today ?? null) : picked, setPicked];
}
