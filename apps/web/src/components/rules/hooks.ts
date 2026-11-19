'use client';

import type { inferRouterOutputs } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { AppRouter } from '../../server/routers/_app';
import type { ReadScope } from './scope';

export { STATE_CODES, scopeQuery, todayISO, type ReadScope } from './scope';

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
