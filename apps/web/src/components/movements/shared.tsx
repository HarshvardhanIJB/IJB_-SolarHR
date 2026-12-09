'use client';

import type { JobSnapshot } from '@solarhr/db';
import { useNs } from '../records/shared';

export const moveTone = {
  pending: 'warning',
  sent_back: 'warning',
  scheduled: 'accent',
  applied: 'positive',
  rejected: 'neutral',
  withdrawn: 'neutral',
  cancelled: 'neutral',
  failed: 'negative',
} as const;

const FIELDS = [
  'title',
  'designation',
  'department',
  'grade',
  'entity',
  'location',
  'manager',
  'positionCode',
] as const;

/** Before and after, field by field; what changes is said in words as well as set apart. */
export function BeforeAfter({ before, after }: { before: JobSnapshot; after: JobSnapshot }) {
  const t = useNs('movements.fields');
  const tr = useNs('movements.record');
  const tf = useNs('movements.form');
  return (
    <dl className="flex flex-col" data-testid="before-after">
      {FIELDS.map((field) => {
        const changed = (before[field] ?? '') !== (after[field] ?? '');
        return (
          <div
            key={field}
            className="grid gap-1 border-b border-border py-3 last:border-b-0 sm:grid-cols-[9rem_minmax(0,1fr)]"
          >
            <dt className="text-callout text-text-2">{t(field)}</dt>
            <dd className="text-body">
              {changed ? (
                <>
                  <span className="sr-only">{tf('before')}: </span>
                  <span className="text-text-2">{before[field] ?? '—'}</span>
                  <span aria-hidden="true"> → </span>
                  <span className="sr-only">
                    {' '}
                    {tf('after')} ({tr('changed')}):{' '}
                  </span>
                  <strong>{after[field] ?? '—'}</strong>
                </>
              ) : (
                (after[field] ?? '—')
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
