'use client';

import type { inferRouterOutputs } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { AppRouter } from '../../server/routers/_app';

export type RulesOutputs = inferRouterOutputs<AppRouter>['rules'];
export type PackItem = RulesOutputs['packs']['list'][number];
export type PackView = RulesOutputs['packs']['get'];
export type VersionDetail = RulesOutputs['versions']['get'];
export type FieldState = VersionDetail['fields'][number];
export type VersionSummary = PackView['versions'][number];
export type DraftSummary = RulesOutputs['versions']['summary'];
export type FieldIssue = Extract<
  RulesOutputs['versions']['submit'],
  { ok: false }
>['issues'][number];

/** Turns an API error into a translated message (server messages are translation keys). */
export function useRulesError() {
  const t = useTranslations('rules.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\./, '');
      if (key && key !== message && t.has(key as never)) return t(key as never);
      return t('generic');
    },
    [t],
  );
}

/** Scope of a read: the state (empty = India-wide) and the date. */
export interface ReadScope {
  asOf: string;
  state: string;
}

export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const STATE_CODES = [
  'AP', 'AR', 'AS', 'BR', 'CG', 'DL', 'GA', 'GJ', 'HR', 'HP', 'JH', 'JK', 'KA', 'KL', 'MP', 'MH',
  'MN', 'ML', 'MZ', 'NL', 'OD', 'PB', 'RJ', 'SK', 'TN', 'TS', 'TR', 'UP', 'UK', 'WB',
] as const;

/** Query string of the scope controls, kept in the address so a view can be shared. */
export function scopeQuery(scope: ReadScope, extra: Record<string, string | undefined> = {}): string {
  const params = new URLSearchParams();
  params.set('asOf', scope.asOf);
  if (scope.state) params.set('state', scope.state);
  for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
  return `?${params.toString()}`;
}

/** Saves text as a download (the pack file). */
export function downloadText(fileName: string, text: string, mediaType = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type: mediaType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
