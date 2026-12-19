'use client';

import { Badge } from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { refusalKey } from '../../lib/refusal-key';
import { Phone, Users, Video } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, type ReactNode } from 'react';

export { useCan, type RouterOutputs } from './hooks';
export { useOrgToday } from '../org-today';

/** Where the interview screens live. */
export const INTERVIEW_PATHS = {
  calendar: '/staff/hiring/interviews',
  mine: '/staff/hiring/my-interviews',
  workspace: (id: string) => `/staff/hiring/my-interviews/${id}`,
  settings: '/staff/hiring/interview-settings',
  inviteFile: (id: string) => `/api/interviews/${id}/invite.ics`,
  candidateInviteFile: (id: string) => `/api/candidate/interviews/${id}/invite.ics`,
} as const;

export type Mode = 'in_person' | 'video' | 'phone';
export type Status = 'scheduled' | 'completed' | 'cancelled' | 'no_show';
export type Response = 'pending' | 'confirmed' | 'reschedule_requested';

export const modeIcon: Record<Mode, ReactNode> = {
  in_person: <Users />,
  video: <Video />,
  phone: <Phone />,
};

export const statusTone = {
  scheduled: 'accent',
  completed: 'positive',
  cancelled: 'neutral',
  no_show: 'warning',
} as const satisfies Record<Status, 'accent' | 'positive' | 'neutral' | 'warning'>;

export const responseTone = {
  pending: 'neutral',
  confirmed: 'positive',
  reschedule_requested: 'warning',
} as const satisfies Record<Response, 'neutral' | 'positive' | 'warning'>;

/**
 * Turns an API error into a translated message. Server messages are translation keys
 * (`errors.interviews.…` from this package, then the pipeline's, the hiring ones and the core's).
 */
export function useInterviewErrorText() {
  const t = useTranslations('interviews.errors');
  const tp = useTranslations('pipeline.errors');
  const th = useTranslations('hiring.errors');
  const to = useTranslations('org.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\./, '');
      if (key && key !== message) {
        const own = key.replace(/^interviews\./, '');
        if (key.startsWith('interviews.') && t.has(own as never)) return t(own as never);
        if (tp.has(key as never)) return tp(key as never);
        if (th.has(key as never)) return th(key as never);
        if (to.has(key as never)) return to(key as never);
        if (t.has(key as never)) return t(key as never);
      }
      return t('generic');
    },
    [t, tp, th, to],
  );
}

/**
 * Why the message service refused to tell a candidate, in words: from the error's code, in the
 * pipeline's own wording. Null when the code is not one of its refusals.
 */
export function useRefusalText() {
  const tp = useTranslations('pipeline.errors');
  return useCallback(
    (code: string | null | undefined): string | null => {
      const key = refusalKey(code);
      return key && tp.has(key as never) ? tp(key as never) : null;
    },
    [tp],
  );
}

export function ModeBadge({ mode }: { mode: Mode }) {
  const t = useTranslations('interviews.mode');
  return (
    <Badge tone="neutral" icon={modeIcon[mode]}>
      {t(mode)}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: Status }) {
  const t = useTranslations('interviews.status');
  return <Badge tone={statusTone[status]}>{t(status)}</Badge>;
}

export function ResponseBadge({ response }: { response: Response }) {
  const t = useTranslations('interviews.response');
  return <Badge tone={responseTone[response]}>{t(response)}</Badge>;
}

/** `Fri 20 Nov` from an ISO date (no time zone arithmetic: the server already gave the local date). */
export function shortDate(iso: string, locale = 'en-IN'): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** `10:30` → `10:30 am` for display. */
export function clock(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

export const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
};
