'use client';

import { Badge, Card } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { CycleOptions, TemplateView } from './model';

/**
 * A template as a card: whom it covers, how peers work, and (opened up) the rating scale and the
 * questions. `actions` are the edit and delete buttons of the set-up; the record shows none.
 */
export function TemplateCard({
  template,
  options,
  actions,
}: {
  template: TemplateView;
  options: CycleOptions | undefined;
  actions?: ReactNode;
}) {
  const t = useTranslations('performanceCycles.templates');
  const gradeNames = template.gradeIds.map(
    (id) => options?.grades.find((g) => g.id === id)?.label ?? null,
  );
  const known = gradeNames.filter((name): name is string => name !== null);
  const covers =
    template.gradeIds.length === 0
      ? t('default')
      : known.length === template.gradeIds.length
        ? t('grades', { names: known.join(', ') })
        : t('gradesCount', { count: template.gradeIds.length });
  const sectionLabel = (section: 'self' | 'manager' | 'peer') =>
    section === 'self'
      ? t('sectionSelf')
      : section === 'manager'
        ? t('sectionManager')
        : t('sectionPeer');
  return (
    <Card padding="md" data-testid="template-card" data-name={template.name}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-headline">{template.name}</h3>
          <p className="mt-0.5 text-callout text-text-2">{covers}</p>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Badge tone={template.peersNamed ? 'accent' : 'neutral'} icon={false}>
          {template.peersNamed ? t('peersNamedSummary') : t('peersAnonymousSummary')}
        </Badge>
        <Badge icon={false}>
          {t('peersRange', { min: template.peersMin, max: template.peersMax })}
        </Badge>
        <Badge icon={false}>{t('scaleCount', { count: template.ratingScale.length })}</Badge>
        <Badge icon={false}>{t('questionCount', { count: template.questions.length })}</Badge>
      </div>
      <details className="mt-3 text-callout">
        <summary className="cursor-pointer text-accent-ink">{t('showDetails')}</summary>
        <div className="mt-3 flex flex-col gap-4">
          <section aria-label={t('scaleSection')}>
            <h4 className="font-medium">{t('scaleSection')}</h4>
            <ol className="mt-1 flex flex-col gap-1">
              {template.ratingScale.map((step) => (
                <li key={step.value}>
                  <span className="num font-medium">{step.value}</span> · {step.label}
                  {step.description && <span className="text-text-2"> — {step.description}</span>}
                </li>
              ))}
            </ol>
          </section>
          <section aria-label={t('questionsSection')}>
            <h4 className="font-medium">{t('questionsSection')}</h4>
            <ul className="mt-1 flex flex-col gap-2">
              {template.questions.map((q) => (
                <li key={q.key}>
                  <span className="block">{q.prompt}</span>
                  <span className="text-caption text-text-2">
                    {sectionLabel(q.section)} ·{' '}
                    {q.kind === 'rating' ? t('kindRating') : t('kindText')}
                    {q.required ? ` · ${t('questionRequired')}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </details>
    </Card>
  );
}
