'use client';

import {
  Badge,
  Banner,
  Button,
  DatePicker,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  SheetTrigger,
} from '@solarhr/ui';
import { FlaskConical, Play } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import type { FieldState, ReadScope } from './hooks';
import { IssueText } from './issues';
import { useRulesError } from './hooks';

export interface VariableDecl {
  name: string;
  type: 'money' | 'number' | 'boolean' | 'text' | 'date';
}

type Components = Extract<FieldState['value'], { kind: 'components' }>['components'];

/**
 * The formula test panel: sample inputs for the declared variables, run against the live rules
 * on a date and place. Shows the result with its explain steps, or the diagnostics with line
 * and column. Read-only: nothing is stored.
 */
export function FormulaTestPanel({
  packKey,
  field,
  source,
  components,
  variables,
  scope,
}: {
  packKey: string;
  field: string;
  source?: string;
  components?: Components;
  variables: VariableDecl[];
  scope: ReadScope;
}) {
  const t = useTranslations('rules.test');
  const errorText = useRulesError();
  const [date, setDate] = useState<string | null>(scope.asOf);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const run = trpc.rules.formula.test.useMutation();
  const state = useMemo(() => (scope.state ? { state: scope.state } : {}), [scope.state]);
  useEffect(() => run.reset(), [source]); // eslint-disable-line react-hooks/exhaustive-deps
  const result = run.data;

  return (
    <div className="flex flex-col gap-4" data-testid="formula-test">
      <p className="text-callout text-text-2">{t('body')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('date')}>
          <DatePicker
            clearable={false}
            value={date}
            onValueChange={setDate}
            placeholder={t('date')}
          />
        </Field>
        {variables.map((v) => (
          <Field key={v.name} label={`${v.name} (${t(`type.${v.type}`)})`}>
            {v.type === 'boolean' ? (
              <Select
                value={inputs[v.name] ?? ''}
                onValueChange={(x) => setInputs((s) => ({ ...s, [v.name]: x }))}
                placeholder={t('choose')}
                options={[
                  { value: 'true', label: t('yes') },
                  { value: 'false', label: t('no') },
                ]}
              />
            ) : (
              <Input
                value={inputs[v.name] ?? ''}
                inputMode={v.type === 'money' || v.type === 'number' ? 'decimal' : 'text'}
                leading={
                  v.type === 'money' ? <span className="text-body text-text-2">₹</span> : undefined
                }
                placeholder={v.type === 'date' ? 'YYYY-MM-DD' : undefined}
                onChange={(e) => setInputs((s) => ({ ...s, [v.name]: e.target.value }))}
              />
            )}
          </Field>
        ))}
      </div>
      <div>
        <Button
          variant="primary"
          leading={<Play />}
          loading={run.isPending}
          disabled={!date}
          onClick={() =>
            run.mutate({
              packKey,
              field,
              ...(source !== undefined ? { source } : {}),
              ...(components ? { components } : {}),
              inputs,
              date: date as string,
              ...state,
            })
          }
        >
          {t('run')}
        </Button>
      </div>
      {run.isError && <Banner tone="negative" title={errorText(run.error)} />}
      {result && !result.ok && (
        <ul
          role="alert"
          aria-label={t('problems')}
          className="flex flex-col gap-2 rounded-control bg-negative-soft px-3 py-2 text-callout text-negative-ink"
        >
          {result.issues.map((issue, i) => (
            <li key={i}>
              <IssueText issue={issue} />
            </li>
          ))}
        </ul>
      )}
      {result && result.ok && result.kind === 'formula' && (
        <div role="status" className="flex flex-col gap-3">
          <p className="text-callout text-text-2">{t('result')}</p>
          <p className="num text-title-1" data-testid="formula-result">
            {result.value}
          </p>
          <Steps steps={result.steps} />
        </div>
      )}
      {result && result.ok && result.kind === 'components' && (
        <div role="status" className="flex flex-col gap-4">
          {result.components.map((c) => (
            <section
              key={c.name}
              aria-label={c.label ?? c.name}
              className="flex flex-col gap-2 rounded-control border border-border p-3"
            >
              <p className="flex flex-wrap items-center gap-2 text-body font-medium">
                {c.label ?? c.name}
                <span className="num">{c.value}</span>
                {!c.eligible && <Badge tone="neutral">{t('notEligible')}</Badge>}
              </p>
              <Steps steps={c.steps} />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function Steps({
  steps,
}: {
  steps: {
    depth: number;
    text: string;
    value: string;
    note?: string | undefined;
    rule?: string | undefined;
  }[];
}) {
  const t = useTranslations('rules.test');
  if (steps.length === 0) return null;
  return (
    <details className="rounded-control bg-surface-2 px-3 py-2 text-callout">
      <summary className="cursor-pointer outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
        {t('steps', { count: steps.length })}
      </summary>
      <ol className="mt-2 flex flex-col gap-1 font-mono text-caption">
        {steps.map((s, i) => (
          <li key={i} style={{ paddingLeft: `${s.depth * 12}px` }}>
            <span>{s.text}</span> <span className="text-text-2">=</span>{' '}
            <span className="num font-medium">{s.value}</span>
            {s.note ? <span className="text-text-2"> ({s.note})</span> : null}
            {s.rule ? <span className="block text-accent-ink">{s.rule}</span> : null}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** "Try it" for a formula or components field on the read screens: the panel in a side sheet. */
export function FormulaTestButton({
  packKey,
  field,
  value,
  variables,
  scope,
}: {
  packKey: string;
  field: string;
  value: FieldState['value'];
  variables: VariableDecl[];
  scope: ReadScope;
}) {
  const t = useTranslations('rules.test');
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button size="sm" leading={<FlaskConical />}>
          {t('open')}
        </Button>
      </SheetTrigger>
      <SheetContent title={t('title', { field })} description={t('description')} width="lg">
        <FormulaTestPanel
          packKey={packKey}
          field={field}
          variables={variables}
          scope={scope}
          {...(value.kind === 'formula' ? { source: value.source } : {})}
          {...(value.kind === 'components' ? { components: value.components } : {})}
        />
      </SheetContent>
    </Sheet>
  );
}
