'use client';

import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import type { HiringSummary, ListPage } from '@solarhr/module-recruitment/client';
import { formatDate, formatMoney, formatPercent } from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams, usePathname, useRouter } from 'next/navigation';
import { useCallback, useMemo } from 'react';
import type { AppRouter } from '../../server/routers/_app';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { MEASURES, type Measure } from './measures';

export type AnalyticsOptions = inferRouterOutputs<AppRouter>['hiringAnalytics']['options'];
export type AnalyticsInput = inferRouterInputs<AppRouter>['hiringAnalytics']['report'];
export type CostEntry = inferRouterOutputs<AppRouter>['hiringAnalytics']['costs']['list'][number];
export type { HiringSummary, ListPage };

export const ANALYTICS_PATH = '/staff/hiring/analytics';

export { MEASURES, type Measure };

export const FILTER_KEYS = [
  'departmentId',
  'locationId',
  'legalEntityId',
  'recruiterUserId',
  'requisitionId',
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

/** The first day of the default period: a year up to the organisation's today. */
export function yearBefore(today: string): string {
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  // The day after the same date last year (29 February counts as 1 March).
  return new Date(Date.UTC(year - 1, month - 1, day + 1)).toISOString().slice(0, 10);
}

/** A day from the address, or nothing when it is not one (a hand-edited or damaged link). */
const dayFrom = (value: string | null) =>
  value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    ? value
    : undefined;

/**
 * The filters live in the address, so a figure, its list and the way back keep them, and a link to
 * a figure shows the same rows.
 */
export function useAnalyticsFilter() {
  const today = useOrgToday();
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();

  const filter = useMemo<AnalyticsInput>(() => {
    const value = (key: string) => params.get(key) ?? undefined;
    return {
      from: dayFrom(params.get('from')) ?? yearBefore(today),
      to: dayFrom(params.get('to')) ?? today,
      departmentId: value('departmentId'),
      locationId: value('locationId'),
      legalEntityId: value('legalEntityId'),
      recruiterUserId: value('recruiterUserId'),
      requisitionId: value('requisitionId'),
    };
  }, [params, today]);

  const change = useCallback(
    (next: Record<string, string | undefined>) => {
      const search = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(next)) {
        if (value) search.set(key, value);
        else search.delete(key);
      }
      const query = search.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );

  /** A link into another analytics screen that keeps the filters. */
  const href = useCallback(
    (path: string, pick?: string) => {
      const search = new URLSearchParams(params.toString());
      if (pick) search.set('pick', pick);
      else search.delete('pick');
      const query = search.toString();
      return query ? `${path}?${query}` : path;
    },
    [params],
  );

  return { filter, change, href, pick: params.get('pick') ?? undefined, today };
}

export function useReport(filter: AnalyticsInput) {
  return trpc.hiringAnalytics.report.useQuery(filter, {
    retry: false,
    placeholderData: (previous) => previous,
  });
}

/** Where the whole list behind a figure downloads from. */
export function exportHref(filter: AnalyticsInput, pick: string): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...filter, pick })) {
    if (value) search.set(key, value);
  }
  return `/api/hiring/analytics/export?${search.toString()}`;
}

export function useFormats() {
  const t = useTranslations('analytics');
  const locale = useLocale();
  return useMemo(
    () => ({
      days: (value: number | null) => (value === null ? t('none') : t('days', { count: value })),
      percent: (value: number | null) => (value === null ? t('none') : formatPercent(value)),
      money: (paise: string | null) => (paise === null ? t('none') : formatMoney(BigInt(paise))),
      date: (value: string | null) => (value === null ? '' : formatDate(value, locale)),
    }),
    [t, locale],
  );
}

/**
 * A fraction or a median for a tile. The count-up rounds every frame to a whole number, so the tile
 * counts in tenths of a percent or tenths of a day and divides again when it writes.
 */
export function countUp(
  figure: number | null,
  scale: number,
  write: (value: number) => string,
): { value: number; format: (value: number | bigint) => string } {
  return {
    value: figure === null ? 0 : Math.round(figure * scale),
    format: (v) => write(Number(v) / scale),
  };
}

export function useAnalyticsErrorText() {
  const t = useTranslations('analytics.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\./, '');
      return key && key !== message && t.has(key as never) ? t(key as never) : t('generic');
    },
    [t],
  );
}
