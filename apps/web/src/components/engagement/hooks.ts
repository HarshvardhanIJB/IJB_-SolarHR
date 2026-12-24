'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../server/routers/_app';
import { trpc } from '../../trpc/client';

export type Outputs = inferRouterOutputs<AppRouter>['engagement'];
export type FeedItem = Outputs['kudos']['feed'][number];
export type NamedItem = Outputs['kudos']['values'][number];
export type Nomination = Outputs['awards']['list'][number];
export type SurveyForm = Outputs['surveys']['form'];
export type SurveyDraft = Outputs['surveys']['get'];
export type SurveyResults = Outputs['surveys']['results'];
export type AudienceOptions = Outputs['surveys']['audienceOptions'];
export type Audience = SurveyDraft['audience'];
export type AnnouncementDraft = Outputs['announcements']['get'];

export const NOBODY: Audience = {
  departmentIds: [],
  locationIds: [],
  gradeIds: [],
  legalEntityIds: [],
};

/** Turns an API error into words: server messages are translation keys (`errors.engagement.x`). */
export function useErrorText() {
  const t = useTranslations('engagement.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.slice(message.lastIndexOf('.') + 1);
      if (/^errors\.(engagement|approvals)\./.test(message) && t.has(key as never)) {
        return t(key as never);
      }
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      if (message === 'errors.core.makerChecker') return t('makerChecker');
      return t('generic');
    },
    [t],
  );
}

/** Which actions to offer, and the organisation's date. Undefined while it loads. */
export function useAccess() {
  return trpc.engagement.me.useQuery(undefined, { retry: false, staleTime: 60_000 }).data;
}
