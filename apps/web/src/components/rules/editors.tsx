'use client';

import {
  Button,
  DatePicker,
  Field,
  Input,
  MoneyInput,
  Select,
  Switch,
  Textarea,
  parseMoney,
} from '@solarhr/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import type { FieldState, FieldIssue, ReadScope, PackView } from './hooks';
import { FormulaTestPanel, type VariableDecl } from './formula-test-panel';
import { FieldIssues, IssueText } from './issues';
import { FormulaView } from './value-view';

export type Value = FieldState['value'];
export type FieldSpec = PackView['pack']['fields'][number];

const PERCENT = /^-?\d{1,6}(\.\d{1,8})?$/;
const DECIMAL = /^-?\d{1,18}(\.\d{1,8})?$/;

const toPaise = (v: bigint | null) => (v === null ? null : v.toString());
const fromPaise = (s: string) => {
  try {
    return BigInt(s);
  } catch {
    return null;
  }
};

/** Pairs of "month=value" typed by a person, as the stored month overrides (money in rupees). */
function overridesToText(
  overrides: { month: number; value: string }[] | undefined,
  money: boolean,
): string {
  return (overrides ?? [])
    .map((o) => {
      if (!money) return `${o.month}=${o.value}`;
      const v = BigInt(o.value);
      const rupees = v / 100n;
      const frac = (v % 100n).toString().padStart(2, '0');
      return `${o.month}=${rupees}${frac === '00' ? '' : `.${frac}`}`;
    })
    .join(', ');
}

function textToOverrides(text: string, money: boolean): { month: number; value: string }[] | null {
  const out: { month: number; value: string }[] = [];
  for (const part of text
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const m = /^(\d{1,2})\s*[=:]\s*(-?[\d.,]+)$/.exec(part);
    if (!m) return null;
    const month = Number(m[1]);
    if (month < 1 || month > 12) return null;
    if (money) {
      const paise = parseMoney(m[2]!);
      if (paise === null) return null;
      out.push({ month, value: paise.toString() });
    } else {
      if (!PERCENT.test(m[2]!)) return null;
      out.push({ month, value: m[2]! });
    }
  }
  return out;
}

/* --------------------------------------------------------------------------- scalar */
function ScalarEditor({
  kind,
  value,
  onChange,
  label,
  options,
  invalid,
  describedBy,
}: {
  kind: 'money' | 'rate' | 'count' | 'date' | 'text' | 'boolean';
  value: Value;
  onChange: (v: Value) => void;
  label: string;
  options?: string[] | undefined;
  invalid: boolean;
  describedBy?: string | undefined;
}) {
  const t = useTranslations('rules.edit');
  switch (kind) {
    case 'money':
      return (
        <MoneyInput
          aria-label={label}
          aria-describedby={describedBy}
          invalid={invalid}
          value={value.kind === 'money' ? fromPaise(value.paise) : null}
          onValueChange={(p) => p !== null && onChange({ kind: 'money', paise: toPaise(p)! })}
          allowNegative
        />
      );
    case 'rate':
      return (
        <Input
          aria-label={label}
          aria-describedby={describedBy}
          invalid={invalid || (value.kind === 'rate' && !PERCENT.test(value.percent))}
          inputMode="decimal"
          className="num"
          trailing={<span className="text-body text-text-2">%</span>}
          value={value.kind === 'rate' ? value.percent : ''}
          onChange={(e) => onChange({ kind: 'rate', percent: e.target.value })}
        />
      );
    case 'count':
      return (
        <Input
          aria-label={label}
          aria-describedby={describedBy}
          invalid={invalid || (value.kind === 'count' && !DECIMAL.test(value.value))}
          inputMode="decimal"
          className="num"
          value={value.kind === 'count' ? value.value : ''}
          onChange={(e) => onChange({ kind: 'count', value: e.target.value })}
        />
      );
    case 'date':
      return (
        <DatePicker
          clearable={false}
          value={value.kind === 'date' ? value.value : null}
          onValueChange={(d) => d && onChange({ kind: 'date', value: d })}
          placeholder={t('pickDate')}
        />
      );
    case 'boolean':
      return (
        <Switch
          aria-label={label}
          checked={value.kind === 'boolean' && value.value}
          onCheckedChange={(v) => onChange({ kind: 'boolean', value: v })}
          label={value.kind === 'boolean' && value.value ? t('yes') : t('no')}
        />
      );
    case 'text':
      return options && options.length > 0 ? (
        <Select
          value={value.kind === 'text' ? value.value : ''}
          onValueChange={(v) => onChange({ kind: 'text', value: v })}
          options={options.map((o) => ({ value: o, label: o }))}
          aria-label={label}
        />
      ) : (
        <Input
          aria-label={label}
          aria-describedby={describedBy}
          invalid={invalid}
          value={value.kind === 'text' ? value.value : ''}
          onChange={(e) => onChange({ kind: 'text', value: e.target.value })}
        />
      );
  }
}

/* --------------------------------------------------------------------------- slabs */
function SlabsEditor({
  value,
  onChange,
  issues,
}: {
  value: Extract<Value, { kind: 'slabs' }>;
  onChange: (v: Value) => void;
  issues: FieldIssue[];
}) {
  const t = useTranslations('rules.edit');
  const money = value.result === 'money';
  const basisMoney = value.basis === 'money';
  const [overrideText, setOverrideText] = useState<Record<number, string>>({});
  const rowIssue = (i: number, part: string) =>
    issues.some((x) => (x.path ?? '').startsWith(`rows.${i}.${part}`));
  const setRow = (i: number, patch: Partial<(typeof value.rows)[number]>) =>
    onChange({ ...value, rows: value.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const last = value.rows.length - 1;
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-callout">
          <caption className="sr-only">{t('slabsCaption')}</caption>
          <thead className="text-left text-caption text-text-2">
            <tr>
              <th scope="col" className="px-1 py-1 font-medium">
                {t('upTo')}
              </th>
              <th scope="col" className="px-1 py-1 font-medium">
                {money ? t('amount') : t('rate')}
              </th>
              <th scope="col" className="px-1 py-1 font-medium">
                {t('overrides')}
              </th>
              <th scope="col" className="px-1 py-1">
                <span className="sr-only">{t('actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {value.rows.map((row, i) => {
              const text = overrideText[i] ?? overridesToText(row.monthOverrides, money);
              const badOverride = textToOverrides(text, money) === null;
              return (
                <tr key={i} className="align-top">
                  <td className="px-1 py-1">
                    {row.upTo === null ? (
                      <span className="flex h-10 items-center text-text-2">{t('noLimit')}</span>
                    ) : basisMoney ? (
                      <MoneyInput
                        aria-label={t('rowUpTo', { row: i + 1 })}
                        invalid={rowIssue(i, 'upTo')}
                        value={fromPaise(row.upTo)}
                        onValueChange={(p) => p !== null && setRow(i, { upTo: toPaise(p)! })}
                      />
                    ) : (
                      <Input
                        aria-label={t('rowUpTo', { row: i + 1 })}
                        invalid={rowIssue(i, 'upTo')}
                        className="num"
                        value={row.upTo}
                        onChange={(e) => setRow(i, { upTo: e.target.value })}
                      />
                    )}
                  </td>
                  <td className="px-1 py-1">
                    {money ? (
                      <MoneyInput
                        aria-label={t('rowValue', { row: i + 1 })}
                        invalid={rowIssue(i, 'value')}
                        value={fromPaise(row.value)}
                        onValueChange={(p) => p !== null && setRow(i, { value: toPaise(p)! })}
                      />
                    ) : (
                      <Input
                        aria-label={t('rowValue', { row: i + 1 })}
                        invalid={rowIssue(i, 'value')}
                        className="num"
                        trailing={<span className="text-body text-text-2">%</span>}
                        value={row.value}
                        onChange={(e) => setRow(i, { value: e.target.value })}
                      />
                    )}
                  </td>
                  <td className="px-1 py-1">
                    <Input
                      aria-label={t('rowOverrides', { row: i + 1 })}
                      invalid={badOverride}
                      placeholder="2=300"
                      className="num"
                      value={text}
                      onChange={(e) => {
                        setOverrideText((s) => ({ ...s, [i]: e.target.value }));
                        const parsed = textToOverrides(e.target.value, money);
                        if (parsed) {
                          const next = { ...row };
                          if (parsed.length > 0) next.monthOverrides = parsed;
                          else delete next.monthOverrides;
                          onChange({
                            ...value,
                            rows: value.rows.map((r, j) => (j === i ? next : r)),
                          });
                        }
                      }}
                    />
                  </td>
                  <td className="px-1 py-1">
                    <div className="flex h-10 items-center gap-1">
                      {i === last && (
                        <Switch
                          aria-label={t('openEnded', { row: i + 1 })}
                          checked={row.upTo === null}
                          onCheckedChange={(on) =>
                            setRow(i, { upTo: on ? null : basisMoney ? '10000000' : '0' })
                          }
                        />
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('removeRow', { row: i + 1 })}
                        disabled={value.rows.length <= 1}
                        onClick={() =>
                          onChange({ ...value, rows: value.rows.filter((_, j) => j !== i) })
                        }
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div>
        <Button
          size="sm"
          leading={<Plus />}
          onClick={() => {
            const rows = [...value.rows];
            const lastRow = rows[rows.length - 1]!;
            // The new row goes after the last bound; an open-ended last row becomes bounded.
            if (lastRow.upTo === null) {
              const prev = rows[rows.length - 2]?.upTo;
              const bound =
                prev && basisMoney
                  ? (BigInt(prev) + 100000n).toString()
                  : prev
                    ? `${Number(prev) + 1}`
                    : basisMoney
                      ? '10000000'
                      : '1';
              rows[rows.length - 1] = { ...lastRow, upTo: bound };
            }
            rows.push({ upTo: null, value: money ? '0' : '0' });
            onChange({ ...value, rows });
          }}
        >
          {t('addRow')}
        </Button>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------- lookup */
function LookupEditor({
  value,
  onChange,
  issues,
}: {
  value: Extract<Value, { kind: 'lookup' }>;
  onChange: (v: Value) => void;
  issues: FieldIssue[];
}) {
  const t = useTranslations('rules.edit');
  const cell = (raw: string, set: (s: string) => void, label: string, invalid: boolean) => {
    switch (value.result) {
      case 'money':
        return (
          <MoneyInput
            aria-label={label}
            invalid={invalid}
            value={fromPaise(raw)}
            onValueChange={(p) => p !== null && set(toPaise(p)!)}
          />
        );
      case 'boolean':
        return (
          <Select
            aria-label={label}
            value={raw === 'true' || raw === 'false' ? raw : ''}
            onValueChange={set}
            options={[
              { value: 'true', label: t('yes') },
              { value: 'false', label: t('no') },
            ]}
          />
        );
      default:
        return (
          <Input
            aria-label={label}
            invalid={invalid}
            className="num"
            value={raw}
            onChange={(e) => set(e.target.value)}
          />
        );
    }
  };
  const bad = (i: number, part: string) =>
    issues.some((x) => (x.path ?? '').startsWith(`rows.${i}.${part}`));
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] border-collapse text-callout">
          <caption className="sr-only">{t('lookupCaption')}</caption>
          <thead className="text-left text-caption text-text-2">
            <tr>
              {value.dimensions.map((d) => (
                <th key={d} scope="col" className="px-1 py-1 font-medium">
                  {d}
                </th>
              ))}
              <th scope="col" className="px-1 py-1 font-medium">
                {t('value')}
              </th>
              <th scope="col" className="px-1 py-1">
                <span className="sr-only">{t('actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {value.rows.map((row, i) => (
              <tr key={i} className="align-top">
                {row.keys.map((k, j) => (
                  <td key={j} className="px-1 py-1">
                    <Input
                      aria-label={`${value.dimensions[j]} ${i + 1}`}
                      invalid={bad(i, 'keys')}
                      value={k}
                      onChange={(e) =>
                        onChange({
                          ...value,
                          rows: value.rows.map((r, x) =>
                            x === i
                              ? {
                                  ...r,
                                  keys: r.keys.map((kk, y) => (y === j ? e.target.value : kk)),
                                }
                              : r,
                          ),
                        })
                      }
                    />
                  </td>
                ))}
                <td className="px-1 py-1">
                  {cell(
                    row.value,
                    (s) =>
                      onChange({
                        ...value,
                        rows: value.rows.map((r, x) => (x === i ? { ...r, value: s } : r)),
                      }),
                    t('rowValue', { row: i + 1 }),
                    bad(i, 'value'),
                  )}
                </td>
                <td className="px-1 py-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('removeRow', { row: i + 1 })}
                    onClick={() =>
                      onChange({ ...value, rows: value.rows.filter((_, x) => x !== i) })
                    }
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Button
          size="sm"
          leading={<Plus />}
          onClick={() =>
            onChange({
              ...value,
              rows: [
                ...value.rows,
                {
                  keys: value.dimensions.map(() => ''),
                  value: value.result === 'boolean' ? 'false' : '0',
                },
              ],
            })
          }
        >
          {t('addRow')}
        </Button>
        <Field label={t('defaultValue')} optionalLabel={t('optional')} className="w-48">
          {cell(
            value.default ?? '',
            (s) => {
              const next = { ...value };
              if (s === '') delete next.default;
              else next.default = s;
              onChange(next);
            },
            t('defaultValue'),
            issues.some((x) => x.path === 'default'),
          )}
        </Field>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------- calendar */
function CalendarEditor({
  value,
  onChange,
}: {
  value: Extract<Value, { kind: 'calendar' }>;
  onChange: (v: Value) => void;
}) {
  const t = useTranslations('rules.edit');
  const set = (i: number, patch: Partial<(typeof value.entries)[number]>) =>
    onChange({
      ...value,
      entries: value.entries.map((e, j) => (j === i ? { ...e, ...patch } : e)),
    });
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3">
        {value.entries.map((e, i) => (
          <li
            key={i}
            className="grid gap-3 rounded-control border border-border p-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            <Field label={t('entryId')}>
              <Input value={e.id} onChange={(ev) => set(i, { id: ev.target.value })} />
            </Field>
            <Field label={t('entryLabel')} className="lg:col-span-2">
              <Input value={e.label} onChange={(ev) => set(i, { label: ev.target.value })} />
            </Field>
            <Field label={t('entryDay')} hint={t('entryDayHint')}>
              <Input
                className="num"
                value={String(e.day)}
                onChange={(ev) => {
                  const v = ev.target.value.trim().toLowerCase();
                  set(i, { day: v === 'last' ? 'last' : Number(v) || 0 });
                }}
              />
            </Field>
            <Field label={t('entryOffset')} hint={t('entryOffsetHint')}>
              <Input
                className="num"
                inputMode="numeric"
                value={String(e.monthOffset)}
                onChange={(ev) => set(i, { monthOffset: Number(ev.target.value) || 0 })}
              />
            </Field>
            <Field label={t('entryMonths')} hint={t('entryMonthsHint')} className="sm:col-span-2">
              <Input
                className="num"
                placeholder="1, 2, 3"
                value={(e.months ?? []).join(', ')}
                onChange={(ev) => {
                  const list = ev.target.value
                    .split(/[,\s]+/)
                    .map(Number)
                    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 12);
                  const next = { ...e };
                  if (list.length > 0) next.months = list;
                  else delete next.months;
                  set(i, next);
                }}
              />
            </Field>
            <div className="flex items-end">
              <Button
                size="sm"
                variant="ghost"
                leading={<Trash2 />}
                onClick={() =>
                  onChange({ ...value, entries: value.entries.filter((_, j) => j !== i) })
                }
              >
                {t('removeEntry')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <div>
        <Button
          size="sm"
          leading={<Plus />}
          onClick={() =>
            onChange({
              ...value,
              entries: [
                ...value.entries,
                { id: `entry_${value.entries.length + 1}`, label: '', day: 1, monthOffset: 1 },
              ],
            })
          }
        >
          {t('addEntry')}
        </Button>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------- formula */
/** Compile problems of the text as it is typed (run-time ones belong to the test panel). */
function useLiveDiagnostics(
  packKey: string,
  field: string,
  input: { source?: string; components?: Extract<Value, { kind: 'components' }>['components'] },
  scope: ReadScope,
): FieldIssue[] {
  const check = trpc.rules.formula.test.useMutation();
  const stamp = JSON.stringify(input);
  const first = useRef(true);
  useEffect(() => {
    const delay = first.current ? 0 : 500;
    first.current = false;
    const handle = setTimeout(
      () =>
        check.mutate({
          packKey,
          field,
          ...input,
          inputs: {},
          date: scope.asOf,
          ...(scope.state ? { state: scope.state } : {}),
        }),
      delay,
    );
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);
  const result = check.data;
  if (!result || result.ok) return [];
  return result.issues.filter((i) => i.code.startsWith('formula.'));
}

function FormulaEditor({
  packKey,
  field,
  label,
  value,
  variables,
  onChange,
  scope,
  saved,
}: {
  packKey: string;
  field: string;
  label: string;
  value: Extract<Value, { kind: 'formula' }>;
  variables: VariableDecl[];
  onChange: (v: Value) => void;
  scope: ReadScope;
  saved: FieldIssue[];
}) {
  const t = useTranslations('rules.edit');
  const diagnostics = useLiveDiagnostics(packKey, field, { source: value.source }, scope);
  return (
    <div className="flex flex-col gap-3">
      <Textarea
        aria-label={label}
        aria-describedby={`issues-${field}`}
        invalid={diagnostics.length > 0}
        rows={Math.min(14, Math.max(4, value.source.split('\n').length + 1))}
        spellCheck={false}
        className="font-mono text-callout"
        value={value.source}
        onChange={(e) => onChange({ kind: 'formula', source: e.target.value })}
      />
      {value.source.trim() && <FormulaView source={value.source} />}
      <p className="text-caption text-text-2">
        {t('variables')}:{' '}
        {variables.length > 0
          ? variables.map((v) => `${v.name} (${v.type})`).join(', ')
          : t('noVariables')}
      </p>
      <FieldIssues
        issues={diagnostics.length > 0 ? diagnostics.map((d) => ({ ...d, field })) : saved}
        field={field}
      />
      <details className="rounded-control border border-border px-3 py-2">
        <summary className="cursor-pointer text-callout font-medium outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
          {t('testPanel')}
        </summary>
        <div className="mt-3">
          <FormulaTestPanel
            packKey={packKey}
            field={field}
            source={value.source}
            variables={variables}
            scope={scope}
          />
        </div>
      </details>
    </div>
  );
}

function ComponentsEditor({
  packKey,
  field,
  value,
  variables,
  onChange,
  scope,
}: {
  packKey: string;
  field: string;
  value: Extract<Value, { kind: 'components' }>;
  variables: VariableDecl[];
  onChange: (v: Value) => void;
  scope: ReadScope;
}) {
  const t = useTranslations('rules.edit');
  const diagnostics = useLiveDiagnostics(packKey, field, { components: value.components }, scope);
  const set = (i: number, patch: Partial<(typeof value.components)[number]>) =>
    onChange({
      ...value,
      components: value.components.map((c, j) => (j === i ? { ...c, ...patch } : c)),
    });
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-4">
        {value.components.map((c, i) => {
          const mine = diagnostics.filter((d) =>
            (d.path ?? '').startsWith(`components.${c.name}.`),
          );
          return (
            <li key={i} className="flex flex-col gap-3 rounded-control border border-border p-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t('componentName')}>
                  <Input value={c.name} onChange={(e) => set(i, { name: e.target.value })} />
                </Field>
                <Field label={t('componentLabel')} optionalLabel={t('optional')}>
                  <Input
                    value={c.label ?? ''}
                    onChange={(e) => {
                      const next = { ...c };
                      if (e.target.value) next.label = e.target.value;
                      else delete next.label;
                      set(i, next);
                    }}
                  />
                </Field>
                <Field label={t('componentResult')}>
                  <Select
                    value={c.result ?? 'money'}
                    onValueChange={(v) => set(i, { result: v as 'money' | 'number' | 'boolean' })}
                    options={(['money', 'number', 'boolean'] as const).map((r) => ({
                      value: r,
                      label: r,
                    }))}
                  />
                </Field>
              </div>
              <Field label={t('componentFormula')}>
                <Textarea
                  rows={3}
                  spellCheck={false}
                  className="font-mono text-callout"
                  invalid={mine.some((d) => d.path?.endsWith('.formula'))}
                  value={c.formula}
                  onChange={(e) => set(i, { formula: e.target.value })}
                />
              </Field>
              <Field label={t('componentEligibility')} optionalLabel={t('optional')}>
                <Textarea
                  rows={2}
                  spellCheck={false}
                  className="font-mono text-callout"
                  invalid={mine.some((d) => d.path?.endsWith('.eligibility'))}
                  value={c.eligibility ?? ''}
                  onChange={(e) => {
                    const next = { ...c };
                    if (e.target.value) next.eligibility = e.target.value;
                    else delete next.eligibility;
                    set(i, next);
                  }}
                />
              </Field>
              {mine.length > 0 && (
                <ul
                  role="alert"
                  className="flex flex-col gap-1.5 rounded-control bg-negative-soft px-3 py-2 text-callout text-negative-ink"
                >
                  {mine.map((d, k) => (
                    <li key={k}>
                      <IssueText issue={{ ...d, field }} />
                    </li>
                  ))}
                </ul>
              )}
              <div>
                <Button
                  size="sm"
                  variant="ghost"
                  leading={<Trash2 />}
                  onClick={() =>
                    onChange({ ...value, components: value.components.filter((_, j) => j !== i) })
                  }
                >
                  {t('removeComponent')}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <div>
        <Button
          size="sm"
          leading={<Plus />}
          onClick={() =>
            onChange({
              ...value,
              components: [
                ...value.components,
                { name: `component_${value.components.length + 1}`, formula: '₹0' },
              ],
            })
          }
        >
          {t('addComponent')}
        </Button>
      </div>
      <p className="text-caption text-text-2">
        {t('variables')}:{' '}
        {variables.length > 0
          ? variables.map((v) => `${v.name} (${v.type})`).join(', ')
          : t('noVariables')}
      </p>
      <details className="rounded-control border border-border px-3 py-2">
        <summary className="cursor-pointer text-callout font-medium outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
          {t('testPanel')}
        </summary>
        <div className="mt-3">
          <FormulaTestPanel
            packKey={packKey}
            field={field}
            components={value.components}
            variables={variables}
            scope={scope}
          />
        </div>
      </details>
    </div>
  );
}

/* --------------------------------------------------------------------------- one field */
/** The editor of one field, by its kind, with the problems found against it listed underneath. */
export function FieldEditor({
  packKey,
  spec,
  value,
  onChange,
  issues,
  scope,
}: {
  packKey: string;
  spec: FieldSpec;
  value: Value;
  onChange: (v: Value) => void;
  issues: FieldIssue[];
  scope: ReadScope;
}) {
  const label = spec.label ?? spec.name;
  const mine = issues.filter((i) => i.field === spec.name);
  const variables = ((spec as { variables?: VariableDecl[] }).variables ?? []) as VariableDecl[];
  let editor;
  switch (spec.kind) {
    case 'slabs':
      editor = value.kind === 'slabs' && (
        <SlabsEditor value={value} onChange={onChange} issues={mine} />
      );
      break;
    case 'lookup':
      editor = value.kind === 'lookup' && (
        <LookupEditor value={value} onChange={onChange} issues={mine} />
      );
      break;
    case 'calendar':
      editor = value.kind === 'calendar' && <CalendarEditor value={value} onChange={onChange} />;
      break;
    case 'formula':
      editor = value.kind === 'formula' && (
        <FormulaEditor
          packKey={packKey}
          field={spec.name}
          label={label}
          value={value}
          variables={variables}
          onChange={onChange}
          scope={scope}
          saved={mine}
        />
      );
      break;
    case 'components':
      editor = value.kind === 'components' && (
        <ComponentsEditor
          packKey={packKey}
          field={spec.name}
          value={value}
          variables={variables}
          onChange={onChange}
          scope={scope}
        />
      );
      break;
    default:
      editor = (
        <ScalarEditor
          kind={spec.kind}
          value={value}
          onChange={onChange}
          label={label}
          options={'options' in spec ? spec.options : undefined}
          invalid={mine.length > 0}
          describedBy={mine.length > 0 ? `issues-${spec.name}` : undefined}
        />
      );
  }
  return (
    <div className="flex flex-col gap-3">
      {editor}
      {spec.kind !== 'formula' && <FieldIssues issues={issues} field={spec.name} />}
    </div>
  );
}
