'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { RouterOutputs as All } from '../org/hooks';

export type MyTax = NonNullable<All['taxDeclarations']['mine']>;
export type Comparison = All['taxDeclarations']['compare'];
export type TaxItem = MyTax['items'][number];
export type TaxRecord = All['taxDeclarations']['record'];
export type TaxQueueRow = All['taxDeclarations']['queue']['rows'][number];
export type Regime = 'new' | 'old';

/** Turns an API error into words: server messages are translation keys (`errors.tax.x`). */
export function useTaxError() {
  const t = useTranslations('taxDeclarations.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message.replace(/^errors\.tax\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      return t('generic');
    },
    [t],
  );
}

/** The words for an item of a declaration. */
export function useItemName() {
  const t = useTranslations('taxDeclarations');
  return useCallback(
    (item: {
      key: string;
      kind: string;
      rent: { from: string; to: string; city: string } | null;
    }) => {
      if (item.kind === 'home_loan') return t('items.homeLoan');
      if (item.kind === 'previous_employer') return t('items.previousEmployer');
      if (item.kind === 'rent' && item.rent)
        return t('items.rent', {
          from: monthLabel(item.rent.from),
          to: monthLabel(item.rent.to),
          city: cityName(t, item.rent.city),
        });
      return t.has(`heads.${item.key}` as never) ? t(`heads.${item.key}` as never) : item.key;
    },
    [t],
  );
}

export const cityName = (
  t: { has: (key: never) => boolean; (key: never): string },
  city: string,
): string =>
  t.has(`cities.${city}` as never)
    ? t(`cities.${city}` as never)
    : city.charAt(0).toUpperCase() + city.slice(1);

const MONTH = new Intl.DateTimeFormat('en-IN', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "Oct 2026" from "2026-10" or any day of that month. */
export const monthLabel = (value: string): string =>
  MONTH.format(new Date(`${value.slice(0, 7)}-01T00:00:00Z`));
