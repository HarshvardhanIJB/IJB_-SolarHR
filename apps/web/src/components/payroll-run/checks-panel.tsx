'use client';

import { Badge, Banner, Button, Card, Skeleton } from '@solarhr/ui';
import { CheckCircle2, ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { monthsText } from '../opening-pay/months';
import { useErrorText, type CheckRow } from './hooks';

/** The pre-run checks in plain words, with the people concerned and where each is fixed. */
export function ChecksPanel({ runId, onTab }: { runId: string; onTab: (tab: string) => void }) {
  const t = useTranslations('payrollRun.checks');
  const errorText = useErrorText();
  const checks = trpc.payrollRun.runs.checks.useQuery({ runId }, { retry: false });
  if (checks.isLoading) return <Skeleton className="h-40" rounded="card" />;
  if (checks.isLoadingError) return <LoadError query={checks} title={errorText(checks.error)} />;
  const data = checks.data;
  if (!data) return null;
  const cards = data.checks.filter((c) => c.key !== 'unverified_rules');
  return (
    <section aria-labelledby="checks-heading" className="flex flex-col gap-3">
      <h2 id="checks-heading" className="text-title-3">
        {t('title')}
      </h2>
      {/* A refresh that failed leaves the checks on screen with the error above them. */}
      {checks.isError && <LoadError query={checks} title={errorText(checks.error)} />}
      {cards.length === 0 ? (
        <Banner tone="positive" title={t('allClear')} />
      ) : (
        <ul className="flex flex-col gap-3" data-testid="checks">
          {cards.map((check) => (
            <CheckCard key={check.key} check={check} onTab={onTab} />
          ))}
        </ul>
      )}
    </section>
  );
}

function linkOf(check: CheckRow, personId: string | null): string | null {
  const l = check.link;
  if (l.kind === 'opening_pay')
    return personId ? `/staff/payroll/opening/people/${personId}` : '/staff/payroll/opening';
  if (l.kind === 'attendance_period') return `/staff/attendance/periods/${l.periodId}`;
  if (l.kind === 'absence' && personId) return `/staff/people/exits/absence/${l.cases[personId]}`;
  if (l.kind === 'run' && personId) return `/staff/payroll/runs/${l.runs[personId]}`;
  if (l.kind === 'person' && personId)
    return `/staff/people/${personId}${l.section === 'pay' ? '?tab=pay' : ''}`;
  return null;
}

function CheckCard({ check, onTab }: { check: CheckRow; onTab: (tab: string) => void }) {
  const t = useTranslations('payrollRun.checks');
  // The opening-pay checks carry the missing months as "2026-04,2026-05".
  const detailText = (detail: string) => {
    if (check.link.kind === 'opening_pay') return monthsText(detail.split(','));
    return t.has(`detail.${detail}` as never) ? t(`detail.${detail}` as never) : detail;
  };
  const [expanded, setExpanded] = useState(check.severity === 'blocking');
  const count =
    check.items.length > 0 ? new Set(check.items.map((i) => i.personId)).size : check.count;
  const tone =
    check.severity === 'blocking'
      ? 'negative'
      : check.severity === 'warning'
        ? 'warning'
        : 'neutral';
  const whole = linkOf(check, null);
  return (
    <li>
      <Card padding="md" data-testid="check" data-key={check.key} data-severity={check.severity}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
            <p className="text-headline">{t(`item.${check.key}.title`)}</p>
            <p className="text-callout text-text-2">{t(`item.${check.key}.text`)}</p>
          </div>
          <Badge tone={tone} icon={check.severity === 'info' ? <CheckCircle2 /> : undefined}>
            {check.items.length > 0 ? t('people', { count }) : t(`severity.${check.severity}`)}
          </Badge>
          {whole && (
            <Button asChild size="sm">
              <Link href={whole}>{t('fix')}</Link>
            </Button>
          )}
          {check.link.kind === 'adjustments' && (
            <Button size="sm" onClick={() => onTab('adjustments')}>
              {t('fix')}
            </Button>
          )}
          {check.link.kind === 'holds' && (
            <Button size="sm" onClick={() => onTab('adjustments')}>
              {t('fix')}
            </Button>
          )}
          {check.items.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={expanded}
              leading={expanded ? <ChevronUp /> : <ChevronDown />}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? t('hide') : t('show')}
            </Button>
          )}
        </div>
        {expanded && check.items.length > 0 && (
          <ul className="mt-3 divide-y divide-border rounded-control border border-border">
            {check.items.map((item, i) => {
              const href = linkOf(check, item.personId);
              return (
                <li
                  key={`${item.personId}-${item.detail}-${i}`}
                  className="flex flex-wrap items-center gap-x-3 px-3 py-2 text-callout"
                  data-testid="check-item"
                >
                  <span className="font-medium">{item.personName}</span>
                  {item.detail && <span className="text-text-2">{detailText(item.detail)}</span>}
                  {href && (
                    <Link href={href} className="ml-auto text-accent-ink hover:underline">
                      {t('fix')}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </li>
  );
}
