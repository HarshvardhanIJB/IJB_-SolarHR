'use client';

import { Avatar, cn } from '@solarhr/ui';
import { Briefcase, Clock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Candidate } from './data/hiring';

/** Pipeline card: match score, experience, last activity. */
export function CandidateCard({ c, overlay }: { c: Candidate; overlay?: boolean }) {
  const t = useTranslations('showcase.pipeline');
  const tone =
    c.match >= 85
      ? 'text-positive-ink bg-positive-soft'
      : c.match >= 70
        ? 'text-accent-ink bg-accent-soft'
        : 'text-text-2 bg-surface-2';
  return (
    <div
      className={cn(
        'cursor-grab rounded-card border border-border bg-surface p-3 shadow-card transition-shadow hover:shadow-popover',
        overlay && 'shadow-none hover:shadow-none',
      )}
    >
      <div className="flex items-start gap-2.5">
        <Avatar name={c.name} size="sm" decorative />
        <div className="min-w-0 flex-1">
          <p className="truncate text-callout font-semibold">{c.name}</p>
          <p className="truncate text-caption font-normal text-text-2">{c.currentTitle}</p>
        </div>
        <span
          className={cn('num shrink-0 rounded-full px-1.5 py-0.5 text-caption', tone)}
          aria-label={t('matchLabel', { score: c.match })}
        >
          {c.match}
        </span>
      </div>
      <div className="mt-3 flex items-center gap-3 text-caption font-normal text-text-2">
        <span className="inline-flex items-center gap-1">
          <Briefcase aria-hidden="true" className="size-3.5" />
          {t('years', { count: c.experienceYears })}
        </span>
        <span className="inline-flex items-center gap-1">
          <Clock aria-hidden="true" className="size-3.5" />
          {c.lastActivity}
        </span>
      </div>
    </div>
  );
}
