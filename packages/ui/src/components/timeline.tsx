import { Check, Clock, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Avatar } from './avatar';

export interface TimelineItem {
  id: string;
  title: ReactNode;
  /** Pre-formatted time (e.g. "2 h ago", "18 Nov, 10:42"). */
  time: ReactNode;
  dateTime?: string;
  actor?: string;
  body?: ReactNode;
  icon?: ReactNode;
  tone?: 'neutral' | 'accent' | 'positive' | 'negative';
}

/** Vertical activity timeline (record pages, right column). Newest first. */
export function Timeline({
  items,
  className,
}: {
  items: TimelineItem[];
  className?: string | undefined;
}) {
  return (
    <ol className={cn('relative flex flex-col', className)}>
      {items.map((it, i) => (
        <li key={it.id} className="relative flex gap-3 pb-5 last:pb-0">
          {i < items.length - 1 && (
            <span
              aria-hidden="true"
              className="absolute left-[13px] top-8 h-[calc(100%-28px)] w-px bg-border"
            />
          )}
          <span
            className={cn(
              'relative z-10 grid size-7 shrink-0 place-items-center rounded-full border border-border bg-surface text-text-2 [&_svg]:size-3.5',
              it.tone === 'accent' && 'border-transparent bg-signal-wash text-signal-ink',
              it.tone === 'positive' && 'border-transparent bg-positive-soft text-positive',
              it.tone === 'negative' && 'border-transparent bg-negative-soft text-negative',
            )}
          >
            {it.icon ??
              (it.actor ? (
                <Avatar name={it.actor} size="xs" decorative />
              ) : (
                <Clock aria-hidden="true" />
              ))}
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <p className="text-body">
              {it.actor && <span className="font-medium">{it.actor} </span>}
              <span className={cn(it.actor && 'text-text-2')}>{it.title}</span>
            </p>
            <time className="num text-callout text-text-2" dateTime={it.dateTime}>
              {it.time}
            </time>
            {it.body && (
              <div className="mt-2 rounded-control bg-surface-2 px-3 py-2 text-callout text-text">
                {it.body}
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export interface ApprovalStep {
  id: string;
  approver: string;
  role: ReactNode;
  state: 'approved' | 'rejected' | 'pending' | 'waiting';
  /** Status label shown to the user (translated by the caller). */
  stateLabel: string;
  time?: ReactNode;
  comment?: ReactNode;
}

/** Approval trail: who approved, who is next, who is waiting. Horizontal on wide, vertical on narrow. */
export function ApprovalTrail({
  steps,
  className,
  label,
}: {
  steps: ApprovalStep[];
  className?: string | undefined;
  label: string;
}) {
  return (
    <ol aria-label={label} className={cn('flex flex-col gap-0', className)}>
      {steps.map((s, i) => {
        const icon =
          s.state === 'approved' ? (
            <Check aria-hidden="true" strokeWidth={2.5} />
          ) : s.state === 'rejected' ? (
            <X aria-hidden="true" strokeWidth={2.5} />
          ) : s.state === 'pending' ? (
            <Clock aria-hidden="true" />
          ) : null;
        return (
          <li
            key={s.id}
            className="relative flex gap-3 pb-4 last:pb-0"
            aria-current={s.state === 'pending' ? 'step' : undefined}
          >
            {i < steps.length - 1 && (
              <span
                aria-hidden="true"
                className={cn(
                  'absolute left-[11px] top-7 h-[calc(100%-24px)] w-0.5 rounded-full',
                  s.state === 'approved' ? 'bg-positive' : 'bg-border',
                )}
              />
            )}
            <span
              className={cn(
                'relative z-10 mt-0.5 grid size-6 shrink-0 place-items-center rounded-full [&_svg]:size-3.5',
                s.state === 'approved' && 'bg-positive text-surface',
                s.state === 'rejected' && 'bg-negative-fill text-on-negative',
                s.state === 'pending' && 'bg-signal-wash text-signal-ink ring-2 ring-signal',
                s.state === 'waiting' && 'border border-dashed border-border-strong bg-surface',
              )}
            >
              {icon}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className="text-body font-medium">{s.approver}</p>
                <p
                  className={cn(
                    'text-callout',
                    s.state === 'approved' && 'text-positive-ink',
                    s.state === 'rejected' && 'text-negative-ink',
                    s.state === 'pending' && 'text-signal-ink',
                    s.state === 'waiting' && 'text-text-2',
                  )}
                >
                  {s.stateLabel}
                  {s.time && <span className="num text-text-2"> · {s.time}</span>}
                </p>
              </div>
              <p className="text-callout text-text-2">{s.role}</p>
              {s.comment && (
                <p className="mt-1.5 rounded-control bg-surface-2 px-3 py-2 text-callout">
                  {s.comment}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
