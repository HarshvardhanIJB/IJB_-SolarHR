'use client';

import {
  MIN_TYPE_PT,
  REGISTER_FIELDS,
  REGISTER_FIGURES,
  REGISTER_PAGES,
  type ColumnSource,
  type LayoutColumn,
  type RegisterLayout,
  tiesToPayments,
} from '@solarhr/module-payroll-outputs/pure';
import { Banner, Checkbox } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import {
  AddButton,
  Checks,
  DecimalsField,
  EntryActions,
  LEAVE_MEASURE_ORDER,
  LinePicker,
  moved,
  PageSection,
  PickField,
  removed,
  replaced,
  Section,
  TextField,
  type Setup,
} from './controls';
import { RowList } from './row-list';

const TYPE_SIZES = [MIN_TYPE_PT, 6.5, 7, 7.5, 8, 9];

const KINDS = ['field', 'leave', 'earningRows', 'lines', 'total', 'figure'] as const;

/** A column of a kind with nothing chosen yet. */
function sourceOf(kind: (typeof KINDS)[number], setup: Setup): ColumnSource {
  switch (kind) {
    case 'field':
      return { type: 'field', field: 'name' };
    case 'leave':
      return {
        type: 'leave',
        types: setup.leaveTypes.slice(0, 1).map((l) => l.code),
        measure: 'opening',
      };
    case 'earningRows':
      return { type: 'earningRows' };
    case 'lines':
      return { type: 'lines', lines: ['pf.employee'], splitByRuleChange: false };
    case 'total':
      return { type: 'total', total: 'gross' };
    case 'figure':
      return { type: 'figure', figure: 'gratuityProvision', lines: [] };
  }
}

/** A key no column has yet. */
const freeKey = (columns: readonly LayoutColumn[]) => {
  let n = columns.length + 1;
  while (columns.some((c) => c.key === `column_${n}`)) n += 1;
  return `column_${n}`;
};

export function RegisterEditor({
  value,
  setup,
  onChange,
  actions,
}: {
  value: RegisterLayout;
  setup: Setup;
  onChange: (value: RegisterLayout) => void;
  /** The screen's preview and send, placed after the heading so the lists do not stand before them. */
  actions: ReactNode;
}) {
  const t = useTranslations('payDocuments.register');
  const tf = useTranslations('payDocuments.fields');
  const tm = useTranslations('payDocuments.measure');
  const ts = useTranslations('payDocuments.source');
  const set = (patch: Partial<RegisterLayout>) => onChange({ ...value, ...patch });
  if (value.design === 'standard')
    return (
      <>
        <Section title={t('standardTitle')}>
          <p className="text-body text-text-2">{t('standardText')}</p>
        </Section>
        {actions}
      </>
    );
  // A column taken away leaves no summary line pointing at it.
  const setColumns = (columns: LayoutColumn[]) =>
    set({
      columns,
      summary: value.summary.filter(
        (s) =>
          s.value.type !== 'column' ||
          columns.some((c) => c.key === (s.value as { key: string }).key),
      ),
    });
  const missing = [
    ...(setup.sourced.gratuityProvision ? [] : [ts('gratuityProvision')]),
    ...(setup.sourced.insuranceCost ? [] : [ts('insuranceCost')]),
  ];
  const columnName = (c: LayoutColumn) =>
    c.label || (c.source.type === 'earningRows' ? t('kind.earningRows') : c.key);
  return (
    <>
      <Section title={t('headingTitle')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={t('title')}
            hint={t('titleHint')}
            value={value.title}
            onChange={(title) => set({ title })}
          />
          <TextField
            label={t('daysLabel')}
            value={value.daysLabel}
            onChange={(daysLabel) => set({ daysLabel })}
          />
          <TextField
            label={t('totalsLabel')}
            value={value.totalsLabel}
            onChange={(totalsLabel) => set({ totalsLabel })}
          />
          <PickField
            label={tf('frame')}
            value={value.frame}
            options={[
              { value: 'logo', label: tf('frameLogoName') },
              { value: 'letterhead', label: tf('frameLetterhead') },
            ]}
            onChange={(frame) => set({ frame })}
          />
          <PickField
            label={t('page')}
            value={value.page}
            options={REGISTER_PAGES.map((p) => ({ value: p, label: p }))}
            onChange={(page) => set({ page })}
          />
          <PickField
            label={t('typeSize')}
            value={String(value.typeSize)}
            options={TYPE_SIZES.map((size) => ({
              value: String(size),
              label: t('points', { size }),
            }))}
            onChange={(size) => set({ typeSize: Number(size) })}
          />
          <PickField
            label={t('fit')}
            value={value.fit}
            options={[
              { value: 'split', label: t('fitSplit') },
              { value: 'one_sheet', label: t('fitOne') },
            ]}
            onChange={(fit) => set({ fit })}
          />
        </div>
      </Section>
      {actions}
      {!tiesToPayments(value) && (
        <div data-testid="register-untied">
          <Banner tone="warning" title={t('untiedTitle')}>
            {t('untied')}
          </Banner>
        </div>
      )}
      <Section title={t('columnsTitle')} hint={t('columnsHint')}>
        {missing.length > 0 && (
          <Banner tone="info" title={t('noSourceTitle')}>
            {t('noSource', { figures: missing.join(', ') })}
          </Banner>
        )}
        <RowList
          testId="columns"
          label={t('columnsTitle')}
          items={value.columns}
          keyOf={(column) => column.key}
          title={(column) => columnName(column)}
          add={
            <AddButton
              onClick={() =>
                setColumns([
                  ...value.columns,
                  {
                    key: freeKey(value.columns),
                    label: '',
                    source: sourceOf('field', setup),
                    shade: false,
                    total: false,
                    decimals: 2,
                  },
                ])
              }
            >
              {tf('addColumn')}
            </AddButton>
          }
        >
          {(column, i, moves) => {
            const patch = (next: Partial<LayoutColumn>) =>
              setColumns(replaced(value.columns, i, { ...column, ...next }));
            const name = columnName(column);
            const source = column.source;
            return (
              <>
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <TextField
                      label={tf('columnLabel', { n: i + 1 })}
                      value={column.label}
                      onChange={(label) => patch({ label })}
                    />
                  </div>
                  <EntryActions
                    name={name}
                    index={i}
                    count={value.columns.length}
                    onMove={(by) => {
                      setColumns(moved(value.columns, i, by));
                      moves.moved(by);
                    }}
                    onRemove={() => {
                      setColumns(removed(value.columns, i));
                      moves.removed();
                    }}
                  />
                </div>
                <div className="mt-3 flex flex-col gap-3">
                  <PickField
                    label={t('kindOf', { name })}
                    value={source.type}
                    options={KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) }))}
                    onChange={(kind) => patch({ source: sourceOf(kind, setup) })}
                  />
                  {source.type === 'field' && (
                    <PickField
                      label={tf('shows')}
                      value={source.field}
                      options={REGISTER_FIELDS.map((f) => ({ value: f, label: ts(f) }))}
                      onChange={(field) => patch({ source: { ...source, field } })}
                    />
                  )}
                  {source.type === 'leave' && (
                    <>
                      <Checks
                        legend={tf('leaveTypesOf', { name })}
                        value={source.types}
                        options={setup.leaveTypes.map((l) => ({ value: l.code, label: l.name }))}
                        onChange={(types) => patch({ source: { ...source, types } })}
                      />
                      <PickField
                        label={tf('measureOf', { name })}
                        value={source.measure}
                        options={LEAVE_MEASURE_ORDER.map((m) => ({ value: m, label: tm(m) }))}
                        onChange={(measure) => patch({ source: { ...source, measure } })}
                      />
                    </>
                  )}
                  {source.type === 'lines' && (
                    <>
                      <LinePicker
                        label={tf('linesOf', { name })}
                        value={source.lines}
                        choices={setup.lines}
                        onChange={(lines) => patch({ source: { ...source, lines } })}
                      />
                      <Checkbox
                        label={t('split')}
                        checked={source.splitByRuleChange}
                        onCheckedChange={(on) =>
                          patch({ source: { ...source, splitByRuleChange: on === true } })
                        }
                      />
                    </>
                  )}
                  {source.type === 'total' && (
                    <PickField
                      label={tf('shows')}
                      value={source.total}
                      options={(
                        ['gross', 'deductions', 'net', 'employer', 'released', 'paid'] as const
                      ).map((v) => ({
                        value: v,
                        label: t(`total.${v}`),
                      }))}
                      onChange={(total) => patch({ source: { ...source, total } })}
                    />
                  )}
                  {source.type === 'figure' && (
                    <>
                      <PickField
                        label={tf('shows')}
                        value={source.figure}
                        options={REGISTER_FIGURES.map((f) => ({ value: f, label: ts(f) }))}
                        onChange={(figure) => patch({ source: { ...source, figure } })}
                      />
                      {source.figure === 'costToCompany' && (
                        <LinePicker
                          label={t('ctcLines', { name })}
                          value={source.lines}
                          choices={setup.lines.filter((l) => l.effect === 'employer')}
                          onChange={(lines) => patch({ source: { ...source, lines } })}
                        />
                      )}
                    </>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <DecimalsField
                      value={column.decimals}
                      onChange={(decimals) => patch({ decimals })}
                    />
                    <div className="flex flex-col gap-2">
                      <Checkbox
                        label={t('shade')}
                        checked={column.shade}
                        onCheckedChange={(on) => patch({ shade: on === true })}
                      />
                      <Checkbox
                        label={t('inTotals')}
                        checked={column.total}
                        onCheckedChange={(on) => patch({ total: on === true })}
                      />
                    </div>
                  </div>
                </div>
              </>
            );
          }}
        </RowList>
      </Section>
      <Section title={t('summaryTitle')} hint={t('summaryHint')}>
        <TextField
          label={t('summaryHeading')}
          value={value.summaryHeading}
          onChange={(summaryHeading) => set({ summaryHeading })}
        />
        <RowList
          testId="summary"
          label={t('summaryTitle')}
          items={value.summary}
          keyOf={(_, i) => String(i)}
          title={(item, i) => item.label || t('summaryLabel', { n: i + 1 })}
          incomplete={(item) => !item.label.trim()}
          add={
            <AddButton
              onClick={() =>
                set({ summary: [...value.summary, { label: '', value: { type: 'people' } }] })
              }
            >
              {t('addSummary')}
            </AddButton>
          }
        >
          {(item, i, moves) => (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1">
                <TextField
                  label={t('summaryLabel', { n: i + 1 })}
                  value={item.label}
                  onChange={(label) =>
                    set({ summary: replaced(value.summary, i, { ...item, label }) })
                  }
                />
              </div>
              <div className="min-w-40 flex-1">
                <PickField
                  label={t('summaryOf', { n: i + 1 })}
                  value={item.value.type === 'people' ? '*people' : item.value.key}
                  options={[
                    { value: '*people', label: t('people') },
                    ...value.columns
                      .filter((c) => !['field', 'leave', 'earningRows'].includes(c.source.type))
                      .map((c) => ({ value: c.key, label: columnName(c) })),
                  ]}
                  onChange={(key) =>
                    set({
                      summary: replaced(value.summary, i, {
                        ...item,
                        value: key === '*people' ? { type: 'people' } : { type: 'column', key },
                      }),
                    })
                  }
                />
              </div>
              <EntryActions
                name={item.label || t('summaryLabel', { n: i + 1 })}
                index={i}
                count={value.summary.length}
                onMove={(by) => {
                  set({ summary: moved(value.summary, i, by) });
                  moves.moved(by);
                }}
                onRemove={() => {
                  set({ summary: removed(value.summary, i) });
                  moves.removed();
                }}
              />
            </div>
          )}
        </RowList>
      </Section>
      <PageSection value={value} onChange={set} />
    </>
  );
}
