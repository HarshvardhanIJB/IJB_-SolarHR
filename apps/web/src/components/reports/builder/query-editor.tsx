'use client';

import {
  COUNT_KEY,
  isComplete,
  isSummable,
  OPERATORS,
  RELATIVE_RANGES,
  sumKey,
  type FilterDef,
  type Operator,
  type QueryDef,
} from '@solarhr/module-reports/client';
import {
  Button,
  Card,
  Checkbox,
  DatePicker,
  Field,
  IconButton,
  Input,
  MoneyInput,
  Select,
} from '@solarhr/ui';
import { Plus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { DatasetView } from './types';

const NONE = '__none';
const CUSTOM = 'custom';

type FieldView = DatasetView['fields'][number];

const emptyValues = (op: Operator): string[] => {
  if (op === 'within') return ['this_month'];
  if (op === 'between') return ['', ''];
  if (op === 'in' || op === 'not_in' || op === 'is_empty' || op === 'is_not_empty') return [];
  return [''];
};

/**
 * For a preview only: a filter still being filled in is left out of the run, and the screen says
 * so. A save never leaves one out: it waits until each is finished or removed.
 */
export function readyQuery(query: QueryDef): QueryDef {
  return { ...query, filters: query.filters.filter(isComplete) };
}

/** A new report of a dataset: its usual columns, nothing filtered. */
export const startQuery = (dataset: DatasetView): QueryDef => ({
  columns: dataset.fields.filter((f) => f.initial).map((f) => f.key),
  filters: [],
  groups: [],
  sums: [],
  sort: [],
  ...(dataset.period ? { period: { preset: 'this_month' as const } } : {}),
});

/** What to show, keep, group and sort: nothing here names a table or takes a written query. */
export function QueryEditor({
  dataset,
  query,
  onChange,
  choices,
  today,
}: {
  dataset: DatasetView;
  query: QueryDef;
  onChange: (query: QueryDef) => void;
  choices: Record<string, string[]>;
  today: string | undefined;
}) {
  const t = useTranslations('reports.builder');
  const field = (key: string): FieldView | undefined => dataset.fields.find((f) => f.key === key);
  const options = dataset.fields.map((f) => ({ value: f.key, label: f.label }));
  const grouped = query.groups.length > 0;
  const set = (part: Partial<QueryDef>) => onChange({ ...query, ...part });

  const setFilter = (index: number, filter: FilterDef) =>
    set({ filters: query.filters.map((f, i) => (i === index ? filter : f)) });

  const setGroup = (index: number, key: string) => {
    const groups = [...query.groups];
    if (key === NONE) groups.splice(index, 1);
    else groups[index] = { field: key };
    set({ groups, sort: [], ...(groups.length === 0 ? { sums: [] } : {}) });
  };

  const sortable = grouped
    ? [
        ...query.groups.map((g) => ({ value: g.field, label: field(g.field)?.label ?? g.field })),
        { value: COUNT_KEY, label: t('count') },
        ...query.sums.map((key) => ({
          value: sumKey(key),
          label: t('totalOf', { column: field(key)?.label ?? key }),
        })),
      ]
    : options;
  const sort = query.sort[0];
  const period = query.period;
  const preset = period && 'preset' in period ? period.preset : period ? CUSTOM : 'this_month';

  return (
    <Card padding="none" className="divide-y divide-border">
      {dataset.period && (
        <div className="p-4">
          <div className="flex flex-wrap items-end gap-4">
            <Field label={dataset.period.label}>
              <Select
                aria-label={dataset.period.label}
                className="w-56 max-w-full"
                value={preset}
                onValueChange={(v) =>
                  set({
                    period:
                      v === CUSTOM
                        ? { from: today ?? '', to: today ?? '' }
                        : { preset: v as (typeof RELATIVE_RANGES)[number] },
                  })
                }
                options={[
                  ...RELATIVE_RANGES.map((r) => ({ value: r, label: t(`range.${r}`) })),
                  { value: CUSTOM, label: t('range.custom') },
                ]}
              />
            </Field>
            {period && 'from' in period && (
              <>
                <Field label={t('from')}>
                  <DatePicker
                    value={period.from || null}
                    onValueChange={(d) => set({ period: { ...period, from: d ?? '' } })}
                    {...(today ? { today } : {})}
                  />
                </Field>
                <Field label={t('to')}>
                  <DatePicker
                    value={period.to || null}
                    onValueChange={(d) => set({ period: { ...period, to: d ?? '' } })}
                    {...(today ? { today } : {})}
                  />
                </Field>
              </>
            )}
          </div>
        </div>
      )}

      <div className="p-4">
        <fieldset>
          <legend className="mb-2 text-headline">{t('group')}</legend>
          <div className="flex flex-wrap items-end gap-4">
            {[0, 1].map((index) => {
              if (index === 1 && !grouped) return null;
              const group = query.groups[index];
              return (
                <div key={index} className="flex flex-wrap items-end gap-2">
                  <Field label={t(index === 0 ? 'groupBy' : 'thenBy')}>
                    <Select
                      aria-label={t(index === 0 ? 'groupBy' : 'thenBy')}
                      className="w-56 max-w-full"
                      value={group?.field ?? NONE}
                      onValueChange={(v) => setGroup(index, v)}
                      options={[{ value: NONE, label: t('noGroup') }, ...options]}
                    />
                  </Field>
                  {group && field(group.field)?.type === 'date' && (
                    <Field label={t('by')}>
                      <Select
                        aria-label={t('by')}
                        className="w-32"
                        value={group.by ?? NONE}
                        onValueChange={(v) =>
                          set({
                            groups: query.groups.map((g, i) =>
                              i === index
                                ? {
                                    field: g.field,
                                    ...(v === NONE ? {} : { by: v as 'month' | 'year' }),
                                  }
                                : g,
                            ),
                          })
                        }
                        options={[
                          { value: NONE, label: t('byDay') },
                          { value: 'month', label: t('byMonth') },
                          { value: 'year', label: t('byYear') },
                        ]}
                      />
                    </Field>
                  )}
                </div>
              );
            })}
          </div>
          {grouped && (
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
              <span className="text-callout text-text-2">{t('counted')}</span>
              {dataset.fields
                .filter((f) => isSummable(f.type))
                .map((f) => (
                  <Checkbox
                    key={f.key}
                    label={t('totalOf', { column: f.label })}
                    checked={query.sums.includes(f.key)}
                    onCheckedChange={(on) =>
                      set({
                        sums:
                          on === true
                            ? [...query.sums, f.key]
                            : query.sums.filter((k) => k !== f.key),
                        sort: [],
                      })
                    }
                  />
                ))}
            </div>
          )}
        </fieldset>
      </div>

      {!grouped && (
        <div className="p-4">
          <fieldset>
            <legend className="mb-2 text-headline">{t('columns')}</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {dataset.fields.map((f) => (
                <Checkbox
                  key={f.key}
                  label={f.label}
                  checked={query.columns.includes(f.key)}
                  onCheckedChange={(on) =>
                    set({
                      // In the dataset's own order, however they were ticked.
                      columns: dataset.fields
                        .map((x) => x.key)
                        .filter((k) => (k === f.key ? on === true : query.columns.includes(k))),
                    })
                  }
                />
              ))}
            </div>
          </fieldset>
        </div>
      )}

      <div className="p-4">
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-headline">{t('filters')}</legend>
          {query.filters.map((filter, index) => {
            const on = field(filter.field);
            if (!on) return null;
            return (
              <div
                key={index}
                className="flex flex-wrap items-end gap-3"
                data-testid={`filter-${index}`}
              >
                <Field label={t('column')}>
                  <Select
                    aria-label={t('column')}
                    className="w-48 max-w-full"
                    value={filter.field}
                    onValueChange={(key) => {
                      const next = field(key)!;
                      const op = OPERATORS[next.type][0]!;
                      setFilter(index, { field: key, op, values: emptyValues(op) });
                    }}
                    options={options}
                  />
                </Field>
                <Field label={t('condition')}>
                  <Select
                    aria-label={t('condition')}
                    className="w-44 max-w-full"
                    value={filter.op}
                    onValueChange={(op) =>
                      setFilter(index, {
                        ...filter,
                        op: op as Operator,
                        values: emptyValues(op as Operator),
                      })
                    }
                    options={(OPERATORS[on.type] as readonly Operator[]).map((op) => ({
                      value: op,
                      label: t(`op.${op}`),
                    }))}
                  />
                </Field>
                <FilterValue
                  field={on}
                  filter={filter}
                  choices={choices[on.key] ?? []}
                  today={today}
                  onChange={(values) => setFilter(index, { ...filter, values })}
                />
                <IconButton
                  variant="ghost"
                  label={t('removeFilter', { column: on.label })}
                  icon={<X />}
                  onClick={() => set({ filters: query.filters.filter((_, i) => i !== index) })}
                />
                {!isComplete(filter) && (
                  <p
                    className="basis-full text-callout text-negative"
                    data-testid={`filter-${index}-unfinished`}
                  >
                    {t('unfinished')}
                  </p>
                )}
              </div>
            );
          })}
          <div>
            <Button
              variant="secondary"
              leading={<Plus />}
              disabled={query.filters.length >= 15}
              onClick={() => {
                const first = dataset.fields[0]!;
                const op = OPERATORS[first.type][0]!;
                set({
                  filters: [...query.filters, { field: first.key, op, values: emptyValues(op) }],
                });
              }}
              data-testid="add-filter"
            >
              {t('addFilter')}
            </Button>
          </div>
        </fieldset>
      </div>

      <div className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <Field label={t('sortBy')}>
            <Select
              aria-label={t('sortBy')}
              className="w-56 max-w-full"
              value={sort?.field ?? NONE}
              onValueChange={(v) =>
                set({ sort: v === NONE ? [] : [{ field: v, dir: sort?.dir ?? 'asc' }] })
              }
              options={[{ value: NONE, label: t('asListed') }, ...sortable]}
            />
          </Field>
          {sort && (
            <Field label={t('direction')}>
              <Select
                aria-label={t('direction')}
                className="w-44"
                value={sort.dir}
                onValueChange={(dir) =>
                  set({ sort: [{ field: sort.field, dir: dir as 'asc' | 'desc' }] })
                }
                options={[
                  { value: 'asc', label: t('ascending') },
                  { value: 'desc', label: t('descending') },
                ]}
              />
            </Field>
          )}
        </div>
      </div>
    </Card>
  );
}

function FilterValue({
  field,
  filter,
  choices,
  today,
  onChange,
}: {
  field: FieldView;
  filter: FilterDef;
  choices: string[];
  today: string | undefined;
  onChange: (values: string[]) => void;
}) {
  const t = useTranslations('reports.builder');
  if (filter.op === 'is_empty' || filter.op === 'is_not_empty') return null;
  if (filter.op === 'within') {
    return (
      <Field label={t('value')}>
        <Select
          aria-label={t('value')}
          className="w-52 max-w-full"
          value={filter.values[0] ?? 'this_month'}
          onValueChange={(v) => onChange([v])}
          options={RELATIVE_RANGES.map((r) => ({ value: r, label: t(`range.${r}`) }))}
        />
      </Field>
    );
  }
  if (field.type === 'choice') {
    // A saved value that no row holds today stays ticked, so it is not lost unseen.
    const all = [...new Set([...choices, ...filter.values])];
    return (
      <fieldset className="max-h-40 min-w-48 overflow-y-auto">
        <legend className="mb-1 text-callout text-text-2">{t('value')}</legend>
        {all.length === 0 && <p className="text-callout text-text-2">{t('noChoices')}</p>}
        <div className="flex flex-col gap-1">
          {all.map((choice) => (
            <Checkbox
              key={choice}
              label={choice}
              checked={filter.values.includes(choice)}
              onCheckedChange={(on) =>
                onChange(
                  on === true
                    ? [...filter.values, choice]
                    : filter.values.filter((v) => v !== choice),
                )
              }
            />
          ))}
        </div>
      </fieldset>
    );
  }
  const count = filter.op === 'between' ? 2 : 1;
  return (
    <>
      {Array.from({ length: count }, (_, i) => {
        const label = count === 1 ? t('value') : t(i === 0 ? 'from' : 'to');
        const value = filter.values[i] ?? '';
        const put = (next: string) =>
          onChange(
            Array.from({ length: count }, (_x, j) => (j === i ? next : (filter.values[j] ?? ''))),
          );
        return (
          <Field key={i} label={label}>
            {field.type === 'date' ? (
              <DatePicker
                value={value || null}
                onValueChange={(d) => put(d ?? '')}
                {...(today ? { today } : {})}
              />
            ) : field.type === 'money' ? (
              <MoneyInput
                value={value ? BigInt(value) : null}
                onValueChange={(p) => put(p === null ? '' : p.toString())}
              />
            ) : (
              <Input
                value={value}
                inputMode={
                  field.type === 'integer' || field.type === 'decimal' ? 'decimal' : 'text'
                }
                onChange={(e) => put(e.target.value)}
              />
            )}
          </Field>
        );
      })}
    </>
  );
}
