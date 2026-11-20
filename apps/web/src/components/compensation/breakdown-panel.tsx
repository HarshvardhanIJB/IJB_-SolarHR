'use client';

import {
  Badge,
  Banner,
  Card,
  CardHeader,
  DatePicker,
  Field,
  Input,
  MoneyInput,
  Select,
  Skeleton,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { IssueLine } from './report-view';
import { rupees, todayISO, type CompInputs, type Preview } from './hooks';

type Component = CompInputs['structures']['preview']['components'][number];

/** Where an annual pay sits between a band's ends, as a bar (no numbers beyond the band itself). */
export function BandBar({
  band,
}: {
  band: { minPaise: string; maxPaise: string; basisPoints: number; state: string };
}) {
  const t = useTranslations('compensation.band');
  const pct = band.state === 'below' ? 0 : band.state === 'above' ? 100 : band.basisPoints / 100;
  return (
    <div className="flex flex-col gap-1" data-testid="band-bar">
      <div
        className="relative h-2 rounded-full bg-surface-3"
        role="img"
        aria-label={t(`state.${band.state}` as never)}
      >
        <span
          className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent-fill ring-2 ring-surface"
          style={{ left: `${pct}%` }}
        />
      </div>
      <div className="flex justify-between text-caption text-text-2">
        <span className="num">{rupees(band.minPaise)}</span>
        <span>{t(`state.${band.state}` as never)}</span>
        <span className="num">{rupees(band.maxPaise)}</span>
      </div>
    </div>
  );
}

const SECTION_ORDER = [
  'earnings',
  'employer',
  'statutory',
  'deductions',
  'arrears',
  'adjustments',
  'recoveries',
];

/**
 * The worked breakdown: the payroll engine run for a sample employee on the structure being
 * designed, with the explain output and the engine's issues exactly as it reports them.
 */
export function BreakdownPanel({
  components,
  grades,
  defaultGrade,
  defaultAnnualPaise,
  states,
}: {
  components: Component[];
  grades: string[];
  defaultGrade: string;
  defaultAnnualPaise: bigint | null;
  states: string[];
}) {
  const t = useTranslations('compensation.breakdown');
  const [grade, setGrade] = useState(defaultGrade);
  const [annual, setAnnual] = useState<bigint | null>(defaultAnnualPaise);
  const [date, setDate] = useState<string>(todayISO());
  const [state, setState] = useState<string>('');
  const [zone, setZone] = useState('');
  const [skill, setSkill] = useState('');
  useEffect(() => {
    if (!grade && defaultGrade) setGrade(defaultGrade);
  }, [defaultGrade, grade]);
  useEffect(() => {
    if (annual === null && defaultAnnualPaise !== null) setAnnual(defaultAnnualPaise);
  }, [annual, defaultAnnualPaise]);

  const input = useDeferredValue({
    components,
    annualPay: annual ? annual.toString() : '',
    gradeCode: grade,
    date,
    state: state || null,
    minimumWage: zone && skill ? { zone, skill } : null,
  });
  const ready = input.components.length > 0 && /^\d+$/.test(input.annualPay) && !!input.gradeCode;
  const preview = trpc.compensation.structures.preview.useQuery(input, {
    enabled: ready,
    retry: false,
    placeholderData: (previous) => previous,
  });
  const data: Preview | undefined = preview.data;

  const bySection = SECTION_ORDER.map((s) => ({
    section: s,
    lines: (data?.lines ?? []).filter((l) => l.section === s),
  })).filter((g) => g.lines.length > 0);

  return (
    <Card>
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('grade')}>
            <Select
              value={grade}
              onValueChange={setGrade}
              options={grades.map((g) => ({ value: g, label: g }))}
              placeholder={t('pickGrade')}
            />
          </Field>
          <Field label={t('annualPay')}>
            <MoneyInput value={annual} onValueChange={setAnnual} aria-label={t('annualPay')} />
          </Field>
          <Field label={t('date')}>
            <DatePicker value={date} onValueChange={(d) => d && setDate(d)} />
          </Field>
          <Field label={t('state')} optionalLabel={t('optional')}>
            <Select
              value={state}
              onValueChange={setState}
              options={[
                { value: '', label: t('anyState') },
                ...states.map((s) => ({ value: s, label: s })),
              ]}
            />
          </Field>
          <Field label={t('zone')} hint={t('minWageHint')} optionalLabel={t('optional')}>
            <Input value={zone} onChange={(e) => setZone(e.target.value)} />
          </Field>
          <Field label={t('skill')} optionalLabel={t('optional')}>
            <Input value={skill} onChange={(e) => setSkill(e.target.value)} />
          </Field>
        </div>
        {!ready && <p className="text-callout text-text-2">{t('needInput')}</p>}
        {preview.isError && <Banner tone="negative" title={t('failed')} />}
        {preview.isLoading && ready && <Skeleton className="h-40 w-full" />}
        {data && (
          <div className="flex flex-col gap-4" data-testid="breakdown">
            <p className="text-callout text-text-2">
              {t('period', { from: data.period.from, to: data.period.to })}
              {data.regime ? ` · ${t(`regimes.${data.regime}` as never)}` : ''}
            </p>
            {data.band && <BandBar band={data.band} />}
            {bySection.map(({ section, lines }) => (
              <div key={section}>
                <h4 className="mb-1 text-callout font-medium text-text-2">
                  {t(`sections.${section}` as never)}
                </h4>
                <ul className="divide-y divide-border rounded-control border border-border">
                  {lines.map((l) => (
                    <li key={l.code} className="p-3" data-testid={`line-${l.code}`}>
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate">{lineLabel(t, l)}</span>
                        <span className="num shrink-0 font-medium">{rupees(l.amount)}</span>
                      </div>
                      {l.explain.length > 0 && (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-caption text-accent-ink">
                            {t('explain')}
                            <span className="sr-only"> {lineLabel(t, l)}</span>
                          </summary>
                          {l.wageBases.length > 0 && (
                            <span className="mt-1 flex flex-wrap items-center gap-1">
                              <span className="text-caption text-text-2">{t('countsTowards')}</span>
                              {l.wageBases.map((b) => (
                                <Badge key={b}>{b}</Badge>
                              ))}
                            </span>
                          )}
                          <pre className="mt-1 overflow-x-auto rounded-control bg-surface-2 p-2 font-mono text-caption">
                            {l.explain.join('\n')}
                          </pre>
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <dl className="grid grid-cols-2 gap-2 rounded-control bg-surface-2 p-3 text-callout">
              {(['gross', 'deductions', 'net', 'employer'] as const).map((k) => (
                <div key={k} className="flex justify-between gap-2">
                  <dt className="text-text-2">{t(`totals.${k}`)}</dt>
                  <dd className="num font-medium">{rupees(data.totals[k])}</dd>
                </div>
              ))}
            </dl>
            {Object.keys(data.wageBases).length > 0 && (
              <details>
                <summary className="cursor-pointer text-callout font-medium">
                  {t('wageBases')}
                </summary>
                <dl className="mt-2 grid gap-1 text-callout sm:grid-cols-2">
                  {Object.entries(data.wageBases).map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-2">
                      <dt className="font-mono text-caption text-text-2">{k}</dt>
                      <dd className="num">{rupees(v)}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
            {data.issues.length > 0 && (
              <div data-testid="engine-issues">
                <h4 className="mb-1 text-callout font-medium text-text-2">{t('issues')}</h4>
                <ul className="flex flex-col gap-2">
                  {data.issues.map((i, n) => (
                    <li
                      key={n}
                      className="flex items-start gap-2 rounded-control border border-border p-2 text-callout"
                    >
                      <Badge tone={i.severity === 'blocking' ? 'negative' : 'warning'}>
                        {t(`severity.${i.severity}` as never)}
                      </Badge>
                      <IssueLine code={i.code} params={i.params} />
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-caption text-text-2">{t('issuesNote')}</p>
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

/** A component label (free text), or the engine's line key mapped to a translated name. */
function lineLabel(
  t: ReturnType<typeof useTranslations>,
  line: { code: string; label: string },
): string {
  if (!line.label.startsWith('payroll.')) return line.label;
  const key = line.label.replace(/^payroll\.line\./, '').replace(/\./g, '_');
  return t.has(`lines.${key}` as never) ? t(`lines.${key}` as never) : line.code;
}
