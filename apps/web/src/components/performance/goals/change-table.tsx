'use client';

import type { GoalUnit } from '@solarhr/module-performance/client';
import { useTranslations } from 'next-intl';
import { CHANGE_FIELDS, useChangeText } from './goal-parts';

type Stored = Record<string, string | number | null>;

/**
 * What a change to a goal touched: for each field what it was and what it becomes. On a phone each
 * field is a small card with both values under its name.
 */
export function ChangeTable({
  unit,
  before,
  patch,
}: {
  /** The goal's unit, to show targets and starting values the way the goal does; null shows them as stored. */
  unit: GoalUnit | null;
  before: Stored;
  patch: Stored;
}) {
  const t = useTranslations('performanceGoals.changes');
  const say = t as unknown as (key: string) => string;
  const text = useChangeText();
  const fields = CHANGE_FIELDS.filter((field) => field in patch);
  return (
    <div
      role="table"
      aria-label={t('tableLabel')}
      className="overflow-hidden rounded-card border border-border"
      data-testid="change-fields"
    >
      <div
        role="row"
        className="hidden gap-4 bg-surface-2 px-4 py-2 text-caption text-text-2 md:grid md:grid-cols-[160px_minmax(0,1fr)_minmax(0,1fr)]"
      >
        <span role="columnheader">{t('fieldHeader')}</span>
        <span role="columnheader">{t('before')}</span>
        <span role="columnheader">{t('after')}</span>
      </div>
      {fields.map((field) => (
        <div
          key={field}
          role="row"
          data-testid="change-field"
          data-field={field}
          className="grid gap-1 border-t border-border px-4 py-3 first:border-t-0 md:grid-cols-[160px_minmax(0,1fr)_minmax(0,1fr)] md:gap-4 md:first:border-t"
        >
          <span role="rowheader" className="text-callout font-medium">
            {say(`field.${field}`)}
          </span>
          <span
            role="cell"
            className="min-w-0 whitespace-pre-wrap break-words text-callout text-text-2"
          >
            <span className="text-caption md:sr-only">{t('before')}: </span>
            <span data-testid="change-before">{text(unit, field, before[field])}</span>
          </span>
          <span role="cell" className="min-w-0 whitespace-pre-wrap break-words text-callout">
            <span className="text-caption text-text-2 md:sr-only">{t('after')}: </span>
            <span data-testid="change-after">{text(unit, field, patch[field])}</span>
          </span>
        </div>
      ))}
    </div>
  );
}
