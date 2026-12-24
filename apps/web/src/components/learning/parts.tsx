'use client';

import { Badge, Card } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { AssignmentView, SessionSummary } from './hooks';
import { dayFirst } from './hooks';

export { ErrorBanner, LinkButton, ListState } from '../helpdesk/parts';

const STATE_TONE = {
  assigned: 'neutral',
  due: 'warning',
  done: 'positive',
  overdue: 'negative',
  cancelled: 'neutral',
} as const;

export function StateBadge({ state }: { state: AssignmentView['state'] }) {
  const t = useTranslations('learning.states');
  return (
    <span data-testid="assignment-state" data-state={state}>
      <Badge tone={STATE_TONE[state]}>{t(state)}</Badge>
    </span>
  );
}

const CERT_TONE = {
  valid: 'positive',
  expiring: 'warning',
  expired: 'negative',
  missing: 'negative',
} as const;

export function CertificateBadge({ state }: { state: keyof typeof CERT_TONE }) {
  const t = useTranslations('learning.certificateStates');
  return (
    <span data-testid="certificate-state" data-state={state}>
      <Badge tone={CERT_TONE[state]}>{t(state)}</Badge>
    </span>
  );
}

const RECORD_TONE = {
  proposed: 'warning',
  confirmed: 'positive',
  rejected: 'negative',
  superseded: 'neutral',
  withdrawn: 'neutral',
  corrected: 'neutral',
} as const;

export function RecordBadge({ status }: { status: keyof typeof RECORD_TONE }) {
  const t = useTranslations('learning.recordStates');
  return (
    <span data-testid="record-status" data-status={status}>
      <Badge tone={RECORD_TONE[status]}>{t(status)}</Badge>
    </span>
  );
}

/** A titled block of a page. */
export function Section({
  title,
  action,
  children,
  testId,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="mb-8" data-testid={testId}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-title-3 font-semibold text-text">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export const Note = ({ children }: { children: ReactNode }) => (
  <p className="text-callout text-text-2">{children}</p>
);

/** A session in a list: when, what, where and whether there is room. */
export function SessionCard({ session }: { session: SessionSummary }) {
  const t = useTranslations('learning.session');
  return (
    <li>
      <Link
        href={`/staff/learning/sessions/${session.id}`}
        className="block rounded-card focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
        data-testid="session-row"
      >
        <Card interactive className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-medium text-text">{session.trainingName}</span>
            <span className="flex flex-wrap gap-2">
              {session.status !== 'scheduled' && (
                <Badge tone={session.status === 'completed' ? 'positive' : 'neutral'}>
                  {t(`status.${session.status}`)}
                </Badge>
              )}
              {session.iAmTrainer && <Badge tone="accent">{t('youTrain')}</Badge>}
              {session.myBooking && <Badge tone="accent">{t('booked')}</Badge>}
            </span>
          </div>
          <Note>
            {dayFirst(session.date)}, {session.startTime}–{session.endTime} ·{' '}
            {session.mode === 'online' ? t('online') : session.place}
          </Note>
          <Note>{t('seats', { taken: session.taken, seats: session.seats })}</Note>
        </Card>
      </Link>
    </li>
  );
}
