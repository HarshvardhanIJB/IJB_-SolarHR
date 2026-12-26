'use client';

import {
  DEFAULT_MARGINS_MM,
  LEAVE_MEASURES,
  MAX_MARGIN_MM,
  type LeaveMeasure,
  type LineRow,
  type PageFields,
  type WordStyle,
} from '@solarhr/module-payroll-outputs/pure';
import { Button, Card, CardHeader, Checkbox, Field, IconButton, Input, Select } from '@solarhr/ui';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { RouterOutputs } from '../org/hooks';
import { RowList } from './row-list';

/*
 * The pieces the three layout editors share. Every list is edited with buttons, so it works by
 * keyboard and on a phone: no dragging.
 */

export type Setup = RouterOutputs['payDocuments']['setup'];
export type LineChoice = Setup['lines'][number];

/** `list` with the item at `at` moved by one place. */
export function moved<T>(list: readonly T[], at: number, by: -1 | 1): T[] {
  const out = [...list];
  const to = at + by;
  if (to < 0 || to >= out.length) return out;
  [out[at], out[to]] = [out[to]!, out[at]!];
  return out;
}

export const replaced = <T,>(list: readonly T[], at: number, value: T): T[] =>
  list.map((item, i) => (i === at ? value : item));

export const removed = <T,>(list: readonly T[], at: number): T[] => list.filter((_, i) => i !== at);

export function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <Card as="section" padding="md">
      <CardHeader title={title} {...(hint ? { subtitle: hint } : {})} />
      <div className="flex flex-col gap-4">{children}</div>
    </Card>
  );
}

/** Up, down and remove for one entry of a list, named after it for screen readers. */
export function EntryActions({
  name,
  index,
  count,
  onMove,
  onRemove,
}: {
  name: string;
  index: number;
  count: number;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const t = useTranslations('payDocuments.list');
  return (
    <div className="flex shrink-0 gap-1">
      <IconButton
        data-entry="up"
        size="sm"
        variant="ghost"
        label={t('up', { name })}
        icon={<ArrowUp />}
        disabled={index === 0}
        onClick={() => onMove(-1)}
      />
      <IconButton
        data-entry="down"
        size="sm"
        variant="ghost"
        label={t('down', { name })}
        icon={<ArrowDown />}
        disabled={index === count - 1}
        onClick={() => onMove(1)}
      />
      <IconButton
        size="sm"
        variant="ghost"
        label={t('remove', { name })}
        icon={<Trash2 />}
        onClick={onRemove}
      />
    </div>
  );
}

export function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button size="sm" leading={<Plus />} onClick={onClick} className="self-start">
      {children}
    </Button>
  );
}

export function TextField({
  label,
  value,
  onChange,
  maxLength = 60,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  hint?: string;
}) {
  return (
    <Field label={label} {...(hint ? { hint } : {})}>
      <Input value={value} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

export function PickField<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: { value: V; label: string }[];
  onChange: (value: V) => void;
}) {
  return (
    <Field label={label}>
      <Select value={value} options={options} onValueChange={(v) => onChange(v as V)} />
    </Field>
  );
}

export function DecimalsField({
  value,
  onChange,
}: {
  value: 0 | 2;
  onChange: (value: 0 | 2) => void;
}) {
  const t = useTranslations('payDocuments.fields');
  return (
    <PickField
      label={t('decimals')}
      value={String(value) as '0' | '2'}
      options={[
        { value: '0', label: t('wholeRupees') },
        { value: '2', label: t('twoDecimals') },
      ]}
      onChange={(v) => onChange(v === '0' ? 0 : 2)}
    />
  );
}

/** Several of a fixed set, as check boxes. */
export function Checks<V extends string>({
  legend,
  options,
  value,
  onChange,
}: {
  legend: string;
  options: { value: V; label: string }[];
  value: readonly V[];
  onChange: (value: V[]) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-callout text-text-2">{legend}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {options.map((o) => (
          <Checkbox
            key={o.value}
            label={o.label}
            checked={value.includes(o.value)}
            onCheckedChange={(on) =>
              onChange(on === true ? [...value, o.value] : value.filter((v) => v !== o.value))
            }
          />
        ))}
      </div>
    </fieldset>
  );
}

export function useLineLabel(choices: readonly LineChoice[]) {
  return (code: string) => {
    const known = choices.find((c) => c.code === code)?.label;
    if (known) return known;
    // A component this company does not have (yet): its name, never the engine's code.
    const last =
      code
        .replace(/\.?\*$/, '')
        .split('.')
        .at(-1) ?? code;
    const words = last.replaceAll('_', ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  };
}

/** The pay lines a row or column takes: chips to remove, a list to add from. */
export function LinePicker({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: readonly string[];
  choices: readonly LineChoice[];
  onChange: (value: string[]) => void;
}) {
  const t = useTranslations('payDocuments.fields');
  const name = useLineLabel(choices);
  const free = choices.filter((c, i) => !value.includes(c.code) && choices.indexOf(c) === i);
  return (
    <Field label={label}>
      <div className="flex flex-col gap-2">
        {value.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {value.map((code) => (
              <li key={code}>
                <Button
                  size="sm"
                  trailing={<X aria-hidden="true" />}
                  aria-label={t('removeLine', { name: name(code) })}
                  onClick={() => onChange(value.filter((v) => v !== code))}
                >
                  {name(code)}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Select
          key={value.join('|')}
          aria-label={t('addLineTo', { name: label })}
          placeholder={t('addLine')}
          options={free.map((c) => ({ value: c.code, label: c.label }))}
          onValueChange={(code) => onChange([...value, code])}
        />
      </div>
    </Field>
  );
}

const blankRow = (label: string): LineRow => ({
  label,
  lines: [],
  other: false,
  always: true,
  empty: 'zero',
  decimals: 2,
});

/** The rows of one side of a table: what each is called and which pay lines add into it. */
export function RowsEditor({
  rows,
  choices,
  onChange,
  addLabel,
  label,
  testId,
}: {
  label: string;
  rows: readonly LineRow[];
  choices: readonly LineChoice[];
  onChange: (rows: LineRow[]) => void;
  addLabel: string;
  testId: string;
}) {
  const t = useTranslations('payDocuments.fields');
  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <RowList
        label={label}
        items={rows}
        keyOf={(_, i) => String(i)}
        title={(row, i) => row.label || t('rowNumber', { n: i + 1 })}
        incomplete={(row) => !row.label.trim()}
        add={<AddButton onClick={() => onChange([...rows, blankRow('')])}>{addLabel}</AddButton>}
      >
        {(row, i, moves) => {
          const set = (patch: Partial<LineRow>) =>
            onChange(replaced(rows, i, { ...row, ...patch }));
          const name = row.label || t('rowNumber', { n: i + 1 });
          return (
            <>
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <TextField
                    label={t('rowLabel', { n: i + 1 })}
                    value={row.label}
                    onChange={(label) => set({ label })}
                  />
                </div>
                <EntryActions
                  name={name}
                  index={i}
                  count={rows.length}
                  onMove={(by) => {
                    onChange(moved(rows, i, by));
                    moves.moved(by);
                  }}
                  onRemove={() => {
                    onChange(removed(rows, i));
                    moves.removed();
                  }}
                />
              </div>
              <div className="mt-3 flex flex-col gap-3">
                <LinePicker
                  label={t('linesOf', { name })}
                  value={row.lines}
                  choices={choices}
                  onChange={(lines) => set({ lines })}
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <PickField
                    label={t('whenNothing')}
                    value={!row.always ? 'omit' : row.empty}
                    options={[
                      { value: 'zero', label: t('showZero') },
                      { value: 'blank', label: t('showBlank') },
                      { value: 'omit', label: t('leaveOut') },
                    ]}
                    onChange={(v) =>
                      set(v === 'omit' ? { always: false } : { always: true, empty: v })
                    }
                  />
                  <DecimalsField value={row.decimals} onChange={(decimals) => set({ decimals })} />
                </div>
                <Checkbox
                  label={t('otherRow')}
                  checked={row.other}
                  onCheckedChange={(on) =>
                    onChange(
                      rows.map((r, at) => ({
                        ...r,
                        other: at === i ? on === true : on === true ? false : r.other,
                      })),
                    )
                  }
                />
              </div>
            </>
          );
        }}
      </RowList>
    </div>
  );
}

export function TotalFields({
  label,
  value,
  onChange,
}: {
  label: string;
  value: { label: string; decimals: 0 | 2 };
  onChange: (value: { label: string; decimals: 0 | 2 }) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField
        label={label}
        value={value.label}
        onChange={(next) => onChange({ ...value, label: next })}
      />
      <DecimalsField
        value={value.decimals}
        onChange={(decimals) => onChange({ ...value, decimals })}
      />
    </div>
  );
}

export function WordsFields({
  value,
  onChange,
}: {
  value: { show: boolean; label: string; style: WordStyle };
  onChange: (value: { show: boolean; label: string; style: WordStyle }) => void;
}) {
  const t = useTranslations('payDocuments.fields');
  return (
    <div className="flex flex-col gap-3">
      <Checkbox
        label={t('showWords')}
        checked={value.show}
        onCheckedChange={(on) => onChange({ ...value, show: on === true })}
      />
      {value.show && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={t('wordsLabel')}
            value={value.label}
            onChange={(label) => onChange({ ...value, label })}
          />
          <PickField
            label={t('wordsStyle')}
            value={value.style}
            options={[
              { value: 'rupees_first', label: t('style.rupees_first') },
              { value: 'rupees_last', label: t('style.rupees_last') },
              { value: 'bare', label: t('style.bare') },
            ]}
            onChange={(style) => onChange({ ...value, style })}
          />
        </div>
      )}
    </div>
  );
}

export interface HeaderField<S extends string> {
  source: S;
  label: string;
  empty: string;
}

/** The boxed header: rows of one or two fields, each a source with the company's words. */
export function HeaderEditor<S extends string>({
  rows,
  sources,
  onChange,
}: {
  rows: readonly HeaderField<S>[][];
  sources: readonly S[];
  onChange: (rows: HeaderField<S>[][]) => void;
}) {
  const t = useTranslations('payDocuments.fields');
  const tSource = useTranslations('payDocuments.source');
  const options = sources.map((s) => ({ value: s, label: tSource(s as never) }));
  const blank = (): HeaderField<S> => ({ source: sources[0]!, label: '', empty: '' });
  return (
    <div className="flex flex-col gap-3" data-testid="header-rows">
      <RowList
        label={t('headerList')}
        items={rows}
        keyOf={(_, i) => String(i)}
        title={(row) => row.map((f) => f.label || tSource(f.source as never)).join(' · ')}
        add={
          <AddButton onClick={() => onChange([...rows, [blank()]])}>{t('addHeaderRow')}</AddButton>
        }
      >
        {(row, i, moves) => (
          <>
            <div className="flex items-center justify-between gap-2">
              <p className="text-callout text-text-2">{t('headerRow', { n: i + 1 })}</p>
              <EntryActions
                name={t('headerRow', { n: i + 1 })}
                index={i}
                count={rows.length}
                onMove={(by) => {
                  onChange(moved(rows, i, by));
                  moves.moved(by);
                }}
                onRemove={() => {
                  onChange(removed(rows, i));
                  moves.removed();
                }}
              />
            </div>
            <div className="mt-2 grid gap-4 md:grid-cols-2">
              {row.map((field, at) => {
                const set = (patch: Partial<HeaderField<S>>) =>
                  onChange(replaced(rows, i, replaced(row, at, { ...field, ...patch })));
                return (
                  <div key={at} className="flex flex-col gap-2">
                    <PickField
                      label={t('shows')}
                      value={field.source}
                      options={options}
                      onChange={(source) => set({ source })}
                    />
                    <TextField
                      label={t('calledOnPaper')}
                      value={field.label}
                      onChange={(label) => set({ label })}
                    />
                    <TextField
                      label={t('whenEmpty')}
                      value={field.empty}
                      maxLength={20}
                      onChange={(empty) => set({ empty })}
                    />
                  </div>
                );
              })}
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="mt-2"
              onClick={() =>
                onChange(replaced(rows, i, row.length === 1 ? [...row, blank()] : [row[0]!]))
              }
            >
              {row.length === 1 ? t('addSecond') : t('removeSecond')}
            </Button>
          </>
        )}
      </RowList>
    </div>
  );
}

export const LEAVE_MEASURE_ORDER: readonly LeaveMeasure[] = LEAVE_MEASURES;

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/** The page every layout prints on: its margins, and lines that run at the top of every page. */
export function PageSection({
  value,
  onChange,
}: {
  value: PageFields;
  onChange: (patch: PageFields) => void;
}) {
  const t = useTranslations('payDocuments.paper');
  const margins = value.marginMm ?? DEFAULT_MARGINS_MM;
  const lines = value.pageLines ?? [];
  return (
    <Section title={t('title')} hint={t('hint')}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {SIDES.map((side) => (
          <Field key={side} label={t(side)}>
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_MARGIN_MM}
              value={String(margins[side])}
              onChange={(e) => {
                const mm = Math.min(MAX_MARGIN_MM, Math.max(0, Number(e.target.value) || 0));
                onChange({ marginMm: { ...margins, [side]: mm } });
              }}
            />
          </Field>
        ))}
      </div>
      <ol className="flex flex-col gap-3">
        {lines.map((line, i) => (
          <li key={i} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <TextField
                label={t('line', { n: i + 1 })}
                value={line}
                onChange={(next) => onChange({ pageLines: replaced(lines, i, next) })}
              />
            </div>
            <EntryActions
              name={line || t('line', { n: i + 1 })}
              index={i}
              count={lines.length}
              onMove={(by) => onChange({ pageLines: moved(lines, i, by) })}
              onRemove={() => onChange({ pageLines: removed(lines, i) })}
            />
          </li>
        ))}
      </ol>
      {lines.length < 3 && (
        <AddButton onClick={() => onChange({ pageLines: [...lines, ''] })}>
          {t('addLine')}
        </AddButton>
      )}
    </Section>
  );
}
