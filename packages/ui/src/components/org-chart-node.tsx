'use client';

import { UserPlus } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Avatar } from './avatar';
import { GradePill } from './badge';
import { tintInk } from './chip';

export interface OrgSeatProps {
  /** Position title. */
  title: string;
  grade: string;
  /** Holder; omit for a vacant seat. */
  person?: { name: string; photo?: string } | undefined;
  /** Translated labels. */
  vacantLabel: string;
  hireLabel: string;
  onHire?: () => void;
  onOpen?: () => void;
  selected?: boolean;
  /** Zoomed-out: render as a dot. */
  condensed?: boolean;
  className?: string | undefined;
}

/**
 * Org-chart seat. Filled: photo, name, title, grade pill. Vacant: dashed outline with a quiet pulse
 * and a Hire button. Condensed: a dot (used when the canvas zooms out).
 */
export function OrgSeat({
  title,
  grade,
  person,
  vacantLabel,
  hireLabel,
  onHire,
  onOpen,
  selected,
  condensed,
  className,
}: OrgSeatProps) {
  const vacant = !person;
  if (condensed) {
    return (
      <span
        role="img"
        aria-label={vacant ? `${title}, ${vacantLabel}` : `${person.name}, ${title}`}
        className={cn(
          'block size-3 rounded-full',
          vacant ? 'sh-pulse border-[1.5px] border-dashed border-accent' : 'bg-text-2',
          className,
        )}
      />
    );
  }
  const identity = (
    <>
      {vacant ? (
        <span className="grid size-10 shrink-0 place-items-center rounded-full border border-dashed border-border-strong text-text-3">
          <UserPlus aria-hidden="true" className="size-4" />
        </span>
      ) : (
        <Avatar
          name={person.name}
          src={person.photo}
          size="md"
          decorative
          className="[&>span]:size-10"
        />
      )}
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-callout font-semibold', vacant && 'text-text-2')}>
          {vacant ? vacantLabel : person.name}
        </span>
        <span className="block truncate text-caption font-normal text-text-2">{title}</span>
        <span className="mt-1 flex items-center gap-1.5">
          <GradePill grade={grade} />
        </span>
      </span>
    </>
  );
  return (
    <div
      className={cn(
        'relative flex w-[212px] items-center gap-2 rounded-card p-3 text-left transition-[transform,border-color] ease-smooth',
        vacant
          ? 'sh-pulse border-[1.5px] border-dashed border-border-strong bg-surface'
          : 'border border-border bg-surface',
        onOpen && 'hover:border-border-strong',
        selected && 'border-focus ring-1 ring-focus',
        className,
      )}
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="-m-1 flex min-w-0 flex-1 items-center gap-3 rounded-control p-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          {identity}
        </button>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-3">{identity}</span>
      )}
      {vacant && onHire && (
        <button
          type="button"
          onClick={onHire}
          // Secondary on purpose: a chart has many vacancies, and a view has one filled button.
          className="hairline inline-flex h-7 shrink-0 items-center self-end rounded-control bg-surface px-3 text-caption font-medium text-accent-ink transition-transform hover:bg-surface-2 active:scale-95"
        >
          {hireLabel}
        </button>
      )}
    </div>
  );
}

export interface OrgClusterProps {
  name: string;
  tint: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** e.g. "6 seats · 2 vacant" (translated). */
  meta: ReactNode;
  children: ReactNode;
  condensed?: boolean;
  /** Headcount shown in condensed mode. */
  headcount?: number;
  className?: string | undefined;
}

const clusterTint = {
  1: 'bg-tint-1/6 border-tint-1/20',
  2: 'bg-tint-2/6 border-tint-2/20',
  3: 'bg-tint-3/7 border-tint-3/22',
  4: 'bg-tint-4/7 border-tint-4/22',
  5: 'bg-tint-5/8 border-tint-5/24',
  6: 'bg-tint-6/6 border-tint-6/20',
  7: 'bg-tint-7/6 border-tint-7/20',
  8: 'bg-tint-8/8 border-tint-8/24',
} as const;
const dot = [
  '',
  'bg-tint-1',
  'bg-tint-2',
  'bg-tint-3',
  'bg-tint-4',
  'bg-tint-5',
  'bg-tint-6',
  'bg-tint-7',
  'bg-tint-8',
];

/** Department cluster: a soft-tinted region that groups seats. */
export function OrgCluster({
  name,
  tint,
  meta,
  children,
  condensed,
  headcount,
  className,
}: OrgClusterProps) {
  return (
    <section
      aria-label={name}
      className={cn('rounded-hero border p-4', clusterTint[tint], className)}
    >
      <header className={cn('mb-3 flex items-center gap-2 px-1', condensed && 'invisible')}>
        <span aria-hidden="true" className={cn('size-2 rounded-full', dot[tint])} />
        <h3 className="text-callout font-semibold">{name}</h3>
        <span className={cn('num text-caption font-normal', tintInk[tint])}>{meta}</span>
      </header>
      {condensed && headcount !== undefined ? (
        <div className="flex h-full flex-col justify-end gap-3 px-1 pb-2">
          <div className="flex flex-wrap gap-2.5">{children}</div>
        </div>
      ) : (
        children
      )}
    </section>
  );
}
