'use client';

import {
  CommandSearchContext,
  formatDate,
  type CommandItem,
  type CommandSearch,
} from '@solarhr/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  CalendarCheck,
  CheckCheck,
  Clock,
  FileText,
  LifeBuoy,
  Plane,
  Receipt,
  UserRound,
  Users,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SearchGroupKind, SearchHit } from '../../server/routers/search';
import { trpc } from '../../trpc/client';
import { holds, matchWaiting, searchStatus, searchWords } from './search-state';

/*
 * The palette's search (UI-07). Nothing is asked until something is typed in the open palette. The
 * server is asked when the typing pauses, by POST so that the words are not in the request address,
 * and the request before is dropped. The answer to the text before stays listed while the next is on
 * its way, for as long as what it was matched on still holds the words. Approvals waiting are the
 * person's own inbox, asked for once and matched here: the inbox is too dear to read on every key.
 *
 * Both are asked even when the browser says it is offline (`networkMode: 'always'`), so that they
 * fail and say so instead of waiting silently and looking like "nothing found".
 */

/** How long the typing pauses before the search is asked. */
const PAUSE_MS = 150;

type FoundKind = SearchGroupKind | 'approvals';
type Shown = Omit<SearchHit, 'matched'>;

const ICONS: Record<FoundKind, ReactNode> = {
  people: <UserRound />,
  candidates: <Users />,
  documents: <FileText />,
  leave: <CalendarCheck />,
  corrections: <Clock />,
  expenses: <Receipt />,
  travel: <Plane />,
  helpdesk: <LifeBuoy />,
  approvals: <CheckCheck />,
};

/** Where each kind's statuses are already put into words. */
const STATUS_KEYS: Partial<Record<FoundKind, string>> = {
  leave: 'leave.request.states',
  corrections: 'attendance.requests.states',
  expenses: 'expenses.status',
  travel: 'travel.status',
  helpdesk: 'helpdesk.status',
};

function useDebounced(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

/** Puts the search into the command palette of the shell inside it. */
export function PaletteSearch({ children }: { children: ReactNode }) {
  const t = useTranslations('search');
  const tx = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const client = trpc.useUtils().client;
  const [typed, setTyped] = useState('');
  const text = typed.trim();
  const asked = useDebounced(text);
  const wanted = searchWords(text).length > 0;

  const result = useQuery({
    queryKey: ['palette-search', asked],
    // The answer keeps the text it is for. The signal cancels the request once the text has moved on.
    queryFn: async ({ signal }) => ({
      q: asked,
      groups: await client.search.query.mutate({ q: asked }, { signal }),
    }),
    enabled: wanted && searchWords(asked).length > 0,
    retry: false,
    staleTime: 10_000,
    gcTime: 60_000,
    placeholderData: keepPreviousData,
    networkMode: 'always',
  });
  const waiting = trpc.approvals.inbox.list.useQuery(
    { limit: 200 },
    { enabled: wanted, retry: false, staleTime: 60_000, networkMode: 'always' },
  );

  const status = searchStatus({
    wanted,
    behind: asked !== text,
    fetching: result.isFetching || (waiting.isFetching && !waiting.data),
    failed: result.isError || waiting.isError,
  });

  const data = wanted ? result.data?.groups : undefined;
  const answeredFor = wanted ? result.data?.q : undefined;
  const inbox = waiting.data;
  const stale = asked !== text || result.isPlaceholderData;
  // An approval can be selected only once the server has answered for this very text. Selected
  // before that, it would keep the selection while the people arrived above it: Enter would open an
  // approval instead of the person typed.
  const answered = !stale && result.isSuccess;
  const items = useMemo<CommandItem[]>(() => {
    const day = (value: string) => formatDate(value, locale, 'short');
    const context = (kind: FoundKind, hit: Shown) => {
      const dates = hit.from
        ? hit.to && hit.to !== hit.from
          ? `${day(hit.from)} – ${day(hit.to)}`
          : day(hit.from)
        : null;
      const statusKey = STATUS_KEYS[kind];
      const words = hit.status && statusKey ? tx(`${statusKey}.${hit.status}` as never) : null;
      return [...hit.details, dates, words].filter(Boolean).join(' · ');
    };
    // A record page reads its tab once: on that very page only a fresh load shows the tab asked for.
    const open = (href: string) => {
      const to = new URL(href, window.location.origin);
      if (to.pathname === window.location.pathname && to.searchParams.has('tab')) {
        window.location.assign(href);
      } else {
        router.push(href);
      }
    };
    const item = (kind: FoundKind, hit: Shown): CommandItem => ({
      id: `found-${kind}-${hit.id}`,
      label: hit.title,
      group: t(`groups.${kind}`),
      icon: ICONS[kind],
      hint: context(kind, hit),
      onRun: () => open(hit.href),
    });
    const words = searchWords(text);
    const found = (data ?? []).flatMap((group) =>
      group.items
        .filter((hit) => !stale || holds(hit.matched, words))
        .map((hit) => item(group.kind, hit)),
    );
    const approval = (request: { requestId: string; title: string; stepName: string }) =>
      item('approvals', {
        id: request.requestId,
        href: `/staff/approvals?request=${request.requestId}`,
        title: request.title,
        details: [request.stepName],
      });
    // Until the answer comes, those listed for the text before stay where they are (while their
    // title still holds the words) and cannot be selected. Their id differs, so that they join the
    // selection as new items once it has.
    const waitingNow = wanted ? (inbox ?? []) : [];
    const approvals = answered
      ? matchWaiting(waitingNow, words).map(approval)
      : matchWaiting(waitingNow, searchWords(answeredFor ?? ''))
          .filter((request) => holds(request.title.toLowerCase(), words))
          .map((request) => {
            const shown = approval(request);
            return { ...shown, id: `held-${shown.id}`, disabled: true };
          });
    return [...found, ...approvals];
  }, [data, answeredFor, inbox, wanted, stale, answered, text, locale, router, t, tx]);

  const { refetch } = result;
  const { refetch: refetchWaiting } = waiting;
  const retry = useCallback(() => {
    void refetch();
    void refetchWaiting();
  }, [refetch, refetchWaiting]);
  const search = useMemo<CommandSearch>(
    () => ({
      onQueryChange: setTyped,
      items,
      status,
      labels: {
        loading: t('loading'),
        failed: t('failed'),
        retry: t('retry'),
        placeholder: t('placeholder'),
      },
      onRetry: retry,
    }),
    [items, status, retry, t],
  );
  return <CommandSearchContext.Provider value={search}>{children}</CommandSearchContext.Provider>;
}
