'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { formatMoney, type Tone } from '@solarhr/ui';
import { formatBps, formatMilli, type Step } from '@solarhr/module-incentives/client';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs as All } from '../org/hooks';

export type SchemeRow = All['incentives']['schemes']['list'][number];
export type SchemeDetail = All['incentives']['schemes']['get'];
export type InputRow = All['incentives']['inputs']['list'][number];
export type CycleRow = All['incentives']['cycles']['list'][number];
export type CycleDetail = All['incentives']['cycles']['get'];

/** Turns an API error into words: server messages are translation keys (`errors.incentives.x`). */
export function useIncentiveError() {
  const t = useTranslations('incentives.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const own = message
        .replace(/^errors\.incentives\.stage\./, 'stage_')
        .replace(/^errors\.incentives\./, '');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      if (message === 'errors.core.notFound') return t('notFound');
      return t('generic');
    },
    [t],
  );
}

export function useMoney() {
  return useCallback(
    (paise: string | bigint | null | undefined): string =>
      paise === null || paise === undefined ? '—' : formatMoney(BigInt(paise), { paise: 'always' }),
    [],
  );
}

const DAY = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "30 Sep 2026" from "2026-09-30": a calendar date, never the browser's day. */
export function dayText(date: string | null | undefined): string {
  return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? DAY.format(new Date(`${date}T00:00:00Z`)) : '—';
}

/** "1 Jan 2027 to 14 Jan 2027". */
export function periodText(from: string, to: string): string {
  return `${dayText(from)} – ${dayText(to)}`;
}

/**
 * Formats the parameters of a working step by the ending of their name (paise as rupees, basis points
 * as a percent, thousandths as a number, ISO dates as days), the same rule the server's own words use.
 */
export function useStepParams() {
  const money = useMoney();
  return useCallback(
    (params: Record<string, string>): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(params)) {
        if (value === '') out[key] = '';
        else if (key.endsWith('Paise')) out[key] = money(value);
        else if (key.endsWith('Bps')) out[key] = `${formatBps(BigInt(value))}%`;
        else if (key.endsWith('Milli')) out[key] = formatMilli(BigInt(value));
        else if (/^\d{4}-\d{2}-\d{2}$/.test(value)) out[key] = dayText(value);
        else out[key] = value;
      }
      return out;
    },
    [money],
  );
}

/** One working step or rule step in words. */
export function useStepText() {
  const t = useTranslations('incentives.words');
  const format = useStepParams();
  const say = t as unknown as (key: string, values?: Record<string, string>) => string;
  return useCallback(
    (step: Step): string => {
      const key = step.code.replace(/\./g, '_');
      return t.has(key as never) ? say(key, format(step.params)) : step.code;
    },
    [t, say, format],
  );
}

export const CYCLE_TONE: Record<string, Tone> = {
  draft: 'neutral',
  computed: 'accent',
  verified: 'accent',
  approved: 'positive',
  paid: 'positive',
  cancelled: 'neutral',
  closed: 'neutral',
};

/** What the signed-in user may do here. The server applies permission and scope again on every call. */
export function useIncentiveAccess() {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  return useMemo(() => {
    const grants = me.data?.grants ?? [];
    const has = (permission: string) =>
      grants.some(
        (g) =>
          g.permission === '*' ||
          g.permission === permission ||
          (g.permission.endsWith('.*') && permission.startsWith(g.permission.slice(0, -1))),
      );
    return {
      ready: me.isSuccess,
      schemeRead: has('incentives.scheme.read'),
      schemeManage: has('incentives.scheme.manage'),
      inputRead: has('incentives.input.read'),
      inputEnter: has('incentives.input.enter'),
      cycleRead: has('incentives.cycle.read'),
      prepare: has('incentives.cycle.prepare'),
      verify: has('incentives.cycle.verify'),
      approve: has('incentives.cycle.approve'),
    };
  }, [me.data, me.isSuccess]);
}
