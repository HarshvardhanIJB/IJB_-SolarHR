'use client';

import { Card, formatDate } from '@solarhr/ui';
import { ExternalLink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { FieldState } from './hooks';
import { ConfidenceBadge, VerificationBadge } from './status';
import { ValueView } from './value-view';

/** One field of a version: its value by kind, where it comes from, how sure we are, who signed it off. */
export function FieldCard({ field, actions }: { field: FieldState; actions?: ReactNode }) {
  const t = useTranslations('rules.field');
  const label = field.label ?? field.field;
  return (
    <Card as="section" aria-labelledby={`field-${field.field}`} className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={`field-${field.field}`} className="text-headline">
            {label}
          </h3>
          <p className="text-caption text-text-2">
            <span className="font-mono">{field.field}</span> · {t(`kind.${field.kind}`)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ConfidenceBadge confidence={field.confidence} sources={field.sources} />
          <VerificationBadge state={field.verification} />
          {actions}
        </div>
      </header>
      <div className="min-w-0">
        <ValueView value={field.value} label={label} />
      </div>
      <ProvenanceBlock field={field} />
    </Card>
  );
}

export function ProvenanceBlock({ field }: { field: FieldState }) {
  const t = useTranslations('rules.field');
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3 text-callout">
      {field.sources.length > 0 ? (
        <ul aria-label={t('sources')} className="flex flex-col gap-1">
          {field.sources.map((s, i) => (
            <li key={`${s.id}-${i}`} className="flex flex-wrap items-baseline gap-x-2">
              {s.url && /^https?:/i.test(s.url) ? (
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-baseline gap-1 text-accent-ink underline-offset-2 hover:underline"
                >
                  {s.title}
                  <ExternalLink aria-hidden="true" className="size-3 shrink-0 translate-y-0.5" />
                  <span className="sr-only">{t('opensNew')}</span>
                </a>
              ) : (
                <span>{s.title}</span>
              )}
              <span className="text-caption text-text-2">
                {s.forValue ? `${t('citedForValue')} · ` : ''}
                {s.section ? `${s.section} · ` : ''}
                {t(`sourceKind.${s.kind}`)}
                {/* Stored data is not trusted: a date that is not one would throw. */}
                {s.accessed && !Number.isNaN(Date.parse(s.accessed))
                  ? ` · ${t('accessed', { date: formatDate(s.accessed) })}`
                  : ''}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-text-2">{t('noSource')}</p>
      )}
      {field.review && (
        <p>
          <span className="font-medium">{t('toConfirm')}</span> {field.review}
        </p>
      )}
      {field.note && <p className="text-text-2">{field.note}</p>}
      {field.verification === 'verified' && (
        <p className="text-text-2">
          {t('verifiedBy', {
            name: field.verifiedByName ?? t('someone'),
            date: field.verifiedAt ? formatDate(field.verifiedAt) : '',
          })}
          {field.verificationNote ? ` — ${field.verificationNote}` : ''}
        </p>
      )}
      {field.enteredByName && field.verification !== 'verified' && (
        <p className="text-text-2">{t('enteredBy', { name: field.enteredByName })}</p>
      )}
    </div>
  );
}
