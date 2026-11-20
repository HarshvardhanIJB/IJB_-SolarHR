'use client';

import { Badge, Banner } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { loose, rupees, type Report } from './hooks';

type Finding = Report['findings'][number];

/** One line per (regime, grade, state): the worst finding, so a wide band does not flood the screen. */
function worstPerPlace(findings: Finding[]): { finding: Finding; count: number }[] {
  const map = new Map<string, { finding: Finding; count: number }>();
  for (const f of findings) {
    const key = `${f.regime}|${f.gradeCode}`;
    const held = map.get(key);
    if (!held) map.set(key, { finding: f, count: 1 });
    else {
      held.count += 1;
      if (BigInt(f.excessPaise) > BigInt(held.finding.excessPaise)) held.finding = f;
    }
  }
  return [...map.values()];
}

/** Engine issue code and its parameters, as the engine reports them. */
export function IssueLine({ code, params }: { code: string; params: Record<string, string> }) {
  const t = useTranslations('compensation.issues');
  const detail = Object.entries(params)
    .filter(([key]) => key !== 'message')
    .map(([key, value]) => `${key}: ${value}`)
    .join(', ');
  return (
    <span className="flex min-w-0 flex-col break-words">
      <span className="font-medium">{t.has(code as never) ? t(code as never) : code}</span>
      <span className="font-mono text-caption break-all text-text-2">
        {code}
        {detail ? ` · ${detail}` : ''}
      </span>
    </span>
  );
}

/**
 * What the validator found: formula problems, engine problems, wage-rule violations (which
 * components, by how much, under which regime) and the engine's other issues as warnings.
 */
export function ReportView({ report }: { report: Report }) {
  const t = useTranslations('compensation.report');
  const td = loose(useTranslations('compensation.report.diag'));
  const tw = loose(useTranslations('compensation.report.warning'));
  const tu = loose(useTranslations('compensation.report.unchecked'));
  const places = worstPerPlace(report.findings);
  const regimes = [...new Set(report.checked.map((c) => c.regime).filter(Boolean))] as string[];
  const gradeCodes = [
    ...new Set(report.checked.map((c) => c.gradeCode).filter(Boolean)),
  ] as string[];
  return (
    <div className="flex flex-col gap-3" data-testid="validation-report">
      {report.ok ? (
        <Banner tone="positive" title={t('validTitle')}>
          {t('validBody', {
            checks: report.checked.length,
            regimes: regimes.map((r) => t(`regimes.${r}` as never)).join(' · '),
            grades: gradeCodes.length > 0 ? gradeCodes.join(', ') : '—',
          })}
        </Banner>
      ) : (
        <Banner tone="negative" title={t('invalidTitle')}>
          {t('invalidBody')}
        </Banner>
      )}
      {report.diagnostics.length > 0 && (
        <ul className="flex flex-col gap-2" data-testid="report-diagnostics">
          {report.diagnostics.map((d, i) => (
            <li
              key={i}
              className="rounded-control border border-border bg-surface-2 p-3 text-callout"
            >
              <span className="font-medium">{d.component ?? t('structure')}</span>
              {d.part ? ` · ${t(`parts.${d.part}` as never)}` : ''}
              <span className="block text-text-2">
                {td.has(d.code) ? td(d.code, { ...d.params }) : d.message}
              </span>
            </li>
          ))}
        </ul>
      )}
      {report.engineProblems.length > 0 && (
        <ul className="flex flex-col gap-2">
          {report.engineProblems.map((p, i) => (
            <li
              key={i}
              className="rounded-control border border-border bg-surface-2 p-3 text-callout"
            >
              <IssueLine code={p.code} params={p.params} />
            </li>
          ))}
        </ul>
      )}
      {report.unchecked.length > 0 && (
        <ul className="flex flex-col gap-2" data-testid="report-unchecked">
          {report.unchecked.map((u, i) => (
            <li
              key={i}
              className="rounded-control border border-border bg-surface-2 p-3 text-callout"
            >
              {tu(u.reason, {
                state: u.state ?? t('country'),
                from: u.from ?? '',
                to: u.to ?? '',
                grade: u.gradeCode ?? '—',
                pay: u.annualPayPaise ? rupees(u.annualPayPaise) : '—',
              })}
            </li>
          ))}
        </ul>
      )}
      {places.length > 0 && (
        <ul className="flex flex-col gap-2" data-testid="report-findings">
          {places.slice(0, 4).map(({ finding: f, count }) => (
            <li
              key={`${f.regime}|${f.gradeCode}`}
              className="rounded-control border border-border bg-surface-2 p-3 text-callout"
            >
              <span className="mb-1 flex flex-wrap items-center gap-2">
                <Badge tone="negative">{t(`regimes.${f.regime}` as never)}</Badge>
                {f.gradeCode && <Badge>{f.gradeCode}</Badge>}
                <span className="num text-text-2">
                  {t('atPay', { pay: rupees(f.annualPayPaise) })}
                </span>
                {count > 1 && (
                  <span className="text-text-2">{t('moreLevels', { count: count - 1 })}</span>
                )}
              </span>
              <span className="block" data-testid="finding-text">
                {t('finding', {
                  excess: rupees(f.excessPaise),
                  excluded: rupees(f.excludedTotalPaise),
                  total: rupees(f.totalRemunerationPaise),
                  cap: f.capSharePercent ?? '—',
                })}
              </span>
              <span className="mt-1 block text-text-2" data-testid="finding-components">
                {t('components')}:{' '}
                {f.components.map((c) => `${c.label} (${rupees(c.amountPaise)})`).join(', ')}
              </span>
            </li>
          ))}
          {places.length > 4 && (
            <li className="text-callout text-text-2">
              {t('morePlaces', { count: places.length - 4 })}
            </li>
          )}
        </ul>
      )}
      {report.warnings.length > 0 && (
        <details className="rounded-control border border-border p-3 text-callout">
          <summary className="cursor-pointer font-medium">
            {t('warnings', { count: report.warnings.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {report.warnings.map((w, i) => (
              <li key={i}>
                {w.code === 'ENGINE_ISSUE' ? (
                  <IssueLine code={w.params.issue ?? w.code} params={w.params} />
                ) : (
                  <span>{tw(w.code, { ...w.params })}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
