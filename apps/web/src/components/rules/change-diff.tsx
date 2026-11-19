'use client';

import { Badge, Card } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { DraftSummary } from './hooks';
import { ValueView } from './value-view';

export type FieldChange = DraftSummary['changes'][number];

/**
 * Before and after of every changed field, side by side (stacked on a phone): what an approver
 * checks before deciding. A field that did not exist before shows "none".
 */
export function ChangeList({
  changes,
  labelOf,
}: {
  changes: FieldChange[];
  /** Display name of a field. */
  labelOf?: (field: string) => string;
}) {
  const t = useTranslations('rules.diff');
  if (changes.length === 0) return <p className="text-callout text-text-2">{t('none')}</p>;
  return (
    <ul className="flex flex-col gap-4">
      {changes.map((c) => {
        const label = labelOf?.(c.field) ?? c.field;
        return (
          <li key={c.field}>
            <Card as="section" aria-labelledby={`diff-${c.field}`} className="flex flex-col gap-3">
              <h3
                id={`diff-${c.field}`}
                className="flex flex-wrap items-center gap-2 text-headline"
              >
                {label}
                <Badge tone="accent">{t('changed')}</Badge>
              </h3>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="min-w-0" data-testid={`before-${c.field}`}>
                  <p className="mb-2 text-caption font-medium uppercase tracking-wide text-text-2">
                    {t('before')}
                  </p>
                  {c.before ? (
                    <ValueView value={c.before} label={`${label} (${t('before')})`} />
                  ) : (
                    <span className="text-callout text-text-2">{t('absent')}</span>
                  )}
                </div>
                <div className="min-w-0" data-testid={`after-${c.field}`}>
                  <p className="mb-2 text-caption font-medium uppercase tracking-wide text-text-2">
                    {t('after')}
                  </p>
                  {c.after ? (
                    <ValueView value={c.after} label={`${label} (${t('after')})`} />
                  ) : (
                    <span className="text-callout text-text-2">{t('absent')}</span>
                  )}
                </div>
              </div>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
