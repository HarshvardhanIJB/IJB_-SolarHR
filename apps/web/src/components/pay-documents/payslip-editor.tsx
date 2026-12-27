'use client';

import {
  FULL_IDENTIFIERS,
  PAYSLIP_FIELDS,
  type PayslipLayout,
  unaddedLeave,
} from '@solarhr/module-payroll-outputs/pure';
import { Banner, Checkbox } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import {
  AddButton,
  Checks,
  EntryActions,
  HeaderEditor,
  LEAVE_MEASURE_ORDER,
  moved,
  PickField,
  removed,
  replaced,
  RowsEditor,
  Section,
  TextField,
  TotalFields,
  WordsFields,
  type Setup,
  PageSection,
} from './controls';
import { RowList } from './row-list';

/** Which identifiers print in full, off unless a company turns one on. */
export function IdentifierSection({
  value,
  onChange,
}: {
  value: PayslipLayout['fullIdentifiers'];
  onChange: (value: PayslipLayout['fullIdentifiers']) => void;
}) {
  const t = useTranslations('payDocuments.identifiers');
  return (
    <Section title={t('title')} hint={t('hint')}>
      <Checks
        legend={t('legend')}
        value={value}
        options={FULL_IDENTIFIERS.map((id) => ({ value: id, label: t(id) }))}
        onChange={onChange}
      />
      <Banner tone="warning" title={t('warningTitle')} show={value.length > 0}>
        {t('warning')}
      </Banner>
    </Section>
  );
}

const SIZES = [1, 0.95, 0.9, 0.88, 0.85, 0.8];

export function PayslipEditor({
  value,
  setup,
  onChange,
  actions,
}: {
  value: PayslipLayout;
  setup: Setup;
  onChange: (value: PayslipLayout) => void;
  /** The screen's preview and send, placed after the heading so the lists do not stand before them. */
  actions: ReactNode;
}) {
  const t = useTranslations('payDocuments.payslip');
  const tf = useTranslations('payDocuments.fields');
  const tm = useTranslations('payDocuments.measure');
  const set = (patch: Partial<PayslipLayout>) => onChange({ ...value, ...patch });
  const sectionChecks = (['ytd', 'employer', 'tax', 'notes', 'bank'] as const).map((key) => (
    <Checkbox
      key={key}
      label={t(`section.${key}`)}
      checked={value.sections[key]}
      onCheckedChange={(on) => set({ sections: { ...value.sections, [key]: on === true } })}
    />
  ));
  const identifiers = (
    <IdentifierSection
      value={value.fullIdentifiers}
      onChange={(fullIdentifiers) => set({ fullIdentifiers })}
    />
  );
  const place = value.rulesNote?.at ?? 'with';
  const pageSections = (
    <>
      <Section title={t('rulesTitle')} hint={t('rulesHint')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <PickField
            label={t('rulesWhere')}
            value={place}
            options={[
              { value: 'with', label: t('rulesWith') },
              { value: 'under_net', label: t('rulesUnderNet') },
              { value: 'foot', label: t('rulesFoot') },
            ]}
            onChange={(at) =>
              set({
                rulesNote: at === 'with' ? undefined : { at, as: value.rulesNote?.as ?? 'count' },
              })
            }
          />
          {value.rulesNote && (
            <PickField
              label={t('rulesForm')}
              value={value.rulesNote.as}
              options={[
                { value: 'count', label: t('rulesCount') },
                { value: 'list', label: t('rulesList') },
              ]}
              onChange={(as) => set({ rulesNote: { at: value.rulesNote!.at, as } })}
            />
          )}
        </div>
      </Section>
      {value.design === 'standard' && (
        <Section title={t('sizeTitle')} hint={t('sizeHint')}>
          <PickField
            label={t('size')}
            value={String(value.scale ?? 1)}
            options={SIZES.map((size) => ({
              value: String(size),
              label: t('percent', { percent: Math.round(size * 100) }),
            }))}
            onChange={(size) => set({ scale: Number(size) })}
          />
        </Section>
      )}
      <PageSection value={value} onChange={set} />
    </>
  );
  if (value.design === 'standard')
    return (
      <>
        <Section title={t('sectionsTitle')} hint={t('sectionsHint')}>
          {sectionChecks}
        </Section>
        {actions}
        {pageSections}
        {identifiers}
      </>
    );
  const earningChoices = setup.lines.filter((l) => l.effect === 'earning');
  const credited = setup.leaveTypes.filter((l) => l.credited);
  const unadded = unaddedLeave(
    value.leave,
    credited.map((l) => l.code),
  ).map((code) => credited.find((l) => l.code === code)!.name);
  const deductionChoices = setup.lines.filter((l) => l.effect === 'deduction');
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
            label={t('adviceTitle')}
            value={value.adviceTitle}
            onChange={(adviceTitle) => set({ adviceTitle })}
          />
          <PickField
            label={tf('frame')}
            value={value.frame}
            options={[
              { value: 'logo', label: tf('frameLogo') },
              { value: 'letterhead', label: tf('frameLetterhead') },
            ]}
            onChange={(frame) => set({ frame })}
          />
          <TextField
            label={t('boxHeading')}
            value={value.headerHeading}
            onChange={(headerHeading) => set({ headerHeading })}
          />
        </div>
      </Section>
      {actions}
      <Section title={t('headerTitle')} hint={t('headerHint')}>
        <HeaderEditor
          rows={value.header}
          sources={PAYSLIP_FIELDS}
          onChange={(header) => set({ header })}
        />
      </Section>
      <Section title={t('earningsTitle')} hint={t('rowsHint')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={tf('columnHeading')}
            value={value.earningsHeading}
            onChange={(earningsHeading) => set({ earningsHeading })}
          />
          <TextField
            label={tf('amountHeading')}
            value={value.amountHeading}
            onChange={(amountHeading) => set({ amountHeading })}
          />
        </div>
        <RowsEditor
          rows={value.earnings}
          choices={earningChoices}
          onChange={(earnings) => set({ earnings })}
          addLabel={t('addEarning')}
          testId="earning-rows"
          label={t('earningsTitle')}
        />
      </Section>
      <Section title={t('deductionsTitle')} hint={t('rowsHint')}>
        <TextField
          label={tf('columnHeading')}
          value={value.deductionsHeading}
          onChange={(deductionsHeading) => set({ deductionsHeading })}
        />
        <RowsEditor
          rows={value.deductions}
          choices={deductionChoices}
          onChange={(deductions) => set({ deductions })}
          addLabel={t('addDeduction')}
          testId="deduction-rows"
          label={t('deductionsTitle')}
        />
      </Section>
      <Section title={t('totalsTitle')}>
        <TotalFields label={tf('gross')} value={value.gross} onChange={(gross) => set({ gross })} />
        <TotalFields
          label={tf('totalDeductions')}
          value={value.totalDeductions}
          onChange={(totalDeductions) => set({ totalDeductions })}
        />
        <TotalFields label={tf('net')} value={value.net} onChange={(net) => set({ net })} />
        <Checkbox
          label={tf('symbol')}
          checked={value.symbol}
          onCheckedChange={(on) => set({ symbol: on === true })}
        />
        <WordsFields value={value.words} onChange={(words) => set({ words })} />
      </Section>
      <Section title={t('leaveTitle')} hint={t('leaveHint')}>
        {unadded.length > 0 && (
          <div data-testid="leave-unadded">
            <Banner tone="warning" title={t('unaddedTitle')}>
              {t('unadded', { types: unadded.join(', ') })}
            </Banner>
          </div>
        )}
        <RowList
          testId="leave-columns"
          label={t('leaveTitle')}
          items={value.leave}
          keyOf={(_, i) => String(i)}
          title={(column, i) => column.label || tf('columnNumber', { n: i + 1 })}
          incomplete={(column) => !column.label.trim()}
          add={
            <AddButton
              onClick={() =>
                set({
                  leave: [
                    ...value.leave,
                    {
                      label: '',
                      types: setup.leaveTypes.slice(0, 1).map((l) => l.code),
                      measure: 'opening',
                    },
                  ],
                })
              }
            >
              {tf('addColumn')}
            </AddButton>
          }
        >
          {(column, i, moves) => {
            const patch = (next: Partial<typeof column>) =>
              set({ leave: replaced(value.leave, i, { ...column, ...next }) });
            const name = column.label || tf('columnNumber', { n: i + 1 });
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
                    count={value.leave.length}
                    onMove={(by) => {
                      set({ leave: moved(value.leave, i, by) });
                      moves.moved(by);
                    }}
                    onRemove={() => {
                      set({ leave: removed(value.leave, i) });
                      moves.removed();
                    }}
                  />
                </div>
                <div className="mt-3 flex flex-col gap-3">
                  <Checks
                    legend={tf('leaveTypesOf', { name })}
                    value={column.types}
                    options={setup.leaveTypes.map((l) => ({ value: l.code, label: l.name }))}
                    onChange={(types) => patch({ types })}
                  />
                  <PickField
                    label={tf('measureOf', { name })}
                    value={column.measure}
                    options={LEAVE_MEASURE_ORDER.map((m) => ({ value: m, label: tm(m) }))}
                    onChange={(measure) => patch({ measure })}
                  />
                </div>
              </>
            );
          }}
        </RowList>
      </Section>
      <Section title={t('sectionsTitle')}>{sectionChecks}</Section>
      {pageSections}
      {identifiers}
    </>
  );
}
