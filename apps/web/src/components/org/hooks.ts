'use client';

import type { inferRouterOutputs } from '@trpc/server';
import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { AppRouter } from '../../server/routers/_app';

export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type PositionRow = RouterOutputs['org']['positions']['list'][number];

/** True when the signed-in user holds `permission` (any scope; the server still applies scope). */
export function useCan() {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  const grants = me.data?.grants;
  const can = useCallback(
    (permission: string) =>
      (grants ?? []).some(
        (g) =>
          g.permission === '*' ||
          g.permission === permission ||
          (g.permission.endsWith('.*') && permission.startsWith(g.permission.slice(0, -1))),
      ),
    [grants],
  );
  return { can, ready: me.isSuccess };
}

/** Reference data for names and select options. Missing permissions just give empty lists. */
export function useLookups() {
  const opts = { staleTime: 30_000, retry: false } as const;
  const departments = trpc.org.departments.list.useQuery(undefined, opts);
  const grades = trpc.org.grades.list.useQuery(undefined, opts);
  const entities = trpc.org.entities.list.useQuery(undefined, opts);
  const locations = trpc.org.locations.list.useQuery(undefined, opts);
  const costCentres = trpc.org.costCentres.list.useQuery(undefined, opts);
  const designations = trpc.org.designations.list.useQuery(undefined, opts);
  return useMemo(() => {
    const dep = departments.data ?? [];
    const gr = grades.data ?? [];
    const en = entities.data ?? [];
    const lo = locations.data ?? [];
    const cc = costCentres.data ?? [];
    const de = designations.data ?? [];
    return {
      departments: dep,
      grades: gr,
      entities: en,
      locations: lo,
      costCentres: cc,
      designations: de,
      department: (id: string | null | undefined) => dep.find((d) => d.id === id)?.name ?? '',
      grade: (id: string | null | undefined) => gr.find((g) => g.id === id)?.code ?? '',
      entity: (id: string | null | undefined) => en.find((e) => e.id === id)?.code ?? '',
      entityName: (id: string | null | undefined) => en.find((e) => e.id === id)?.legalName ?? '',
      location: (id: string | null | undefined) => lo.find((l) => l.id === id)?.name ?? '',
      costCentre: (id: string | null | undefined) => cc.find((c) => c.id === id)?.code ?? '',
      loading: departments.isLoading || grades.isLoading,
    };
  }, [departments, grades, entities, locations, costCentres, designations]);
}

/** Turns an API error into a translated message (server messages are translation keys). */
export function useErrorText() {
  const t = useTranslations('org.errors');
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

/** Today as YYYY-MM-DD in the browser's zone (default of date fields). */
export function todayISO(): string {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}
