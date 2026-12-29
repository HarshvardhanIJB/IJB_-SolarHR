import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export type IllustrationName =
  'people' | 'inbox' | 'search' | 'calendar' | 'documents' | 'chart' | 'org' | 'done';

/**
 * Line illustrations drawn for SolarHR: a soft tinted disc, hairline objects, one amber detail.
 * They use currentColor and tokens so they follow the theme.
 */
export function Illustration({
  name,
  className,
}: {
  name: IllustrationName;
  className?: string | undefined;
}) {
  return (
    <svg
      viewBox="0 0 160 120"
      className={cn('h-28 w-auto', className)}
      aria-hidden="true"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <ellipse cx="80" cy="62" rx="58" ry="50" className="fill-surface-2" />
      <g strokeWidth="1.5" className="stroke-text-3">
        {ILLUSTRATIONS[name]}
      </g>
    </svg>
  );
}

const ILLUSTRATIONS: Record<IllustrationName, ReactNode> = {
  people: (
    <>
      <rect x="40" y="44" width="80" height="50" rx="10" className="fill-surface" />
      <circle cx="64" cy="64" r="8" />
      <path d="M52 84c2-7 7-10 12-10s10 3 12 10" />
      <path d="M86 60h22M86 68h16M86 76h20" />
      <circle cx="112" cy="40" r="10" className="fill-surface stroke-signal" />
      <path d="M112 35v10M107 40h10" className="stroke-signal" />
    </>
  ),
  inbox: (
    <>
      <path d="M44 66l10-24h52l10 24v22a6 6 0 0 1-6 6H50a6 6 0 0 1-6-6z" className="fill-surface" />
      <path d="M44 66h22l4 8h20l4-8h22" />
      <path d="M70 52h20M74 58h12" className="stroke-signal" />
    </>
  ),
  search: (
    <>
      <circle cx="74" cy="58" r="22" className="fill-surface" />
      <path d="M90 74l18 18" strokeWidth="3" />
      <path d="M64 58h20" className="stroke-signal" />
    </>
  ),
  calendar: (
    <>
      <rect x="44" y="36" width="72" height="62" rx="10" className="fill-surface" />
      <path d="M44 52h72M60 30v12M100 30v12" />
      <path d="M58 64h8M76 64h8M94 64h8M58 78h8M76 78h8" />
      <rect x="92" y="74" width="12" height="10" rx="3" className="stroke-signal" />
    </>
  ),
  documents: (
    <>
      <rect x="56" y="30" width="54" height="68" rx="8" className="fill-surface" />
      <rect x="46" y="40" width="54" height="68" rx="8" className="fill-surface" />
      <path d="M58 58h30M58 66h30M58 74h20" />
      <path d="M58 88l6 6 12-12" className="stroke-signal" />
    </>
  ),
  chart: (
    <>
      <rect x="40" y="34" width="80" height="64" rx="10" className="fill-surface" />
      <path d="M54 84V70M68 84V60M82 84V66M96 84V52" strokeWidth="4" />
      <path d="M52 56l16-10 14 6 18-14" className="stroke-signal" />
    </>
  ),
  org: (
    <>
      <rect x="66" y="26" width="28" height="20" rx="6" className="fill-surface" />
      <path d="M80 46v12M50 58h60M50 58v10M80 58v10M110 58v10" />
      <rect x="38" y="68" width="24" height="18" rx="5" className="fill-surface" />
      <rect x="68" y="68" width="24" height="18" rx="5" className="fill-surface" />
      <rect
        x="98"
        y="68"
        width="24"
        height="18"
        rx="5"
        strokeDasharray="3 3"
        className="fill-surface stroke-signal"
      />
    </>
  ),
  done: (
    <>
      <circle cx="80" cy="62" r="26" className="fill-surface" />
      <path d="M68 62l8 8 16-16" strokeWidth="2.5" className="stroke-positive" />
    </>
  ),
};

export interface EmptyStateProps {
  /** Which drawing; `false` for none, in either register. Default "inbox". */
  illustration?: IllustrationName | false;
  title: ReactNode;
  /** One sentence. */
  description?: ReactNode;
  /** One action. */
  action?: ReactNode;
  className?: string | undefined;
  compact?: boolean;
  /** Heading level of the title; default "h3". */
  as?: 'h2' | 'h3' | 'h4';
}

/** Empty / first-run: one sentence, one action. The illustration shows in the personal register only. */
export function EmptyState({
  illustration = 'inbox',
  title,
  description,
  action,
  className,
  compact,
  as: Heading = 'h3',
}: EmptyStateProps) {
  return (
    <div
      data-empty="true"
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'gap-2 py-8' : 'gap-3 py-16',
        className,
      )}
    >
      {illustration && (
        <Illustration
          name={illustration}
          className={cn('sh-empty-art', compact ? 'h-20' : 'h-28')}
        />
      )}
      <Heading className={cn('text-headline', illustration && 'mt-2')}>{title}</Heading>
      {description && <p className="max-w-sm text-pretty text-body text-text-2">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
