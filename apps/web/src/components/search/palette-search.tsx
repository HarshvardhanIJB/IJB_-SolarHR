'use client';

import {
  CommandSearchContext,
  formatDate,
  type CommandItem,
  type CommandSearch,
} from '@solarhr/ui';
import { keepPreviousData } from '@tanstack/react-query';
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

/*
 * The palette's server search (UI-07). Nothing is asked until something is typed in the open
 * palette; a request goes when the typing pauses, and the one before it is dropped. The answer to
 * the text before stays on screen while the next is on its way, so the list does not jump.
 */

/** How long the typing pauses before the search is asked. */
const PAUSE_MS = 150;
/** The server answers from two characters. */
const MIN_LENGTH = 2;

const ICONS: Record<SearchGroupKind, ReactNode> = {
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
const STATUS_KEYS: Partial<Record<SearchGroupKind, string>> = {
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

/** Puts the server search into the command palette of the shell inside it. */
export function PaletteSearch({ children }: { children: ReactNode }) {
  const t = useTranslations('search');
  const tx = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const [typed, setTyped] = useState('');
  const text = typed.trim();
  const asked = useDebounced(text);
  const wanted = text.length >= MIN_LENGTH;
  const result = trpc.search.query.useQuery(
    { q: asked },
    {
      enabled: wanted && asked.length >= MIN_LENGTH,
      retry: false,
      staleTime: 10_000,
      gcTime: 60_000,
      placeholderData: keepPreviousData,
      // Text that has moved on cancels the request for the text before it.
      trpc: { abortOnUnmount: true },
    },
  );

  const status: CommandSearch['status'] = !wanted
    ? 'idle'
    : asked !== text || result.isFetching
      ? 'loading'
      : result.isError
        ? 'error'
        : 'idle';

  const data = wanted ? result.data : undefined;
  // While the next answer is on its way, only what still holds the typed words stays listed.
  const stale = asked !== text || result.isPlaceholderData;
  const items = useMemo<CommandItem[]>(() => {
    const day = (value: string) => formatDate(value, locale, 'short');
    const context = (kind: SearchGroupKind, hit: SearchHit) => {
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
    const words = text.toLowerCase().split(/\s+/);
    const holds = (item: CommandItem) => {
      const shown = `${item.label} ${item.hint}`.toLowerCase();
      return words.every((word) => shown.includes(word));
    };
    const all = (data ?? []).flatMap((group) =>
      group.items.map((hit) => ({
        id: `found-${group.kind}-${hit.id}`,
        label: hit.title,
        group: t(`groups.${group.kind}`),
        icon: ICONS[group.kind],
        hint: context(group.kind, hit),
        onRun: () => open(hit.href),
      })),
    );
    return stale ? all.filter(holds) : all;
  }, [data, stale, text, locale, router, t, tx]);

  const { refetch } = result;
  const retry = useCallback(() => void refetch(), [refetch]);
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
