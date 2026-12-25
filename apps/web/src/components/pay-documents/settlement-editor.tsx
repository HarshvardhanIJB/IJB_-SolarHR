'use client';

import { SETTLEMENT_FIELDS, type SettlementLayout } from '@solarhr/module-payroll-outputs/pure';
import { Checkbox } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import {
  AddButton,
  Checks,
  EntryActions,
  HeaderEditor,
  moved,
  PageSection,
  PickField,
  removed,
  replaced,
  RowsEditor,
  Section,
  TextField,
  TotalFields,
  WordsFields,
  type Setup,
} from './controls';
import { IdentifierSection } from './payslip-editor';

export function SettlementEditor({
  value,
  setup,
  onChange,
  actions,
}: {
  value: SettlementLayout;
  setup: Setup;
  onChange: (value: SettlementLayout) => void;
  /** The screen's preview and send, placed after the heading so the lists do not stand before them. */
  actions: ReactNode;
}) {
  const t = useTranslations('payDocuments.settlement');
  const tf = useTranslations('payDocuments.fields');
  const set = (patch: Partial<SettlementLayout>) => onChange({ ...value, ...patch });
  if (value.design === 'standard')
    return (
      <>
        <Section title={t('standardTitle')}>
          <p className="text-body text-text-2">{t('standardText')}</p>
        </Section>
        {actions}
      </>
    );
  return (
    <>
      <Section title={t('headingTitle')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={t('title')} value={value.title} onChange={(title) => set({ title })} />
          <PickField
            label={tf('frame')}
            value={value.frame}
            options={[
              { value: 'logo', label: tf('frameLogo') },
              { value: 'letterhead', label: tf('frameLetterhead') },
            ]}
            onChange={(frame) => set({ frame })}
          />
        </div>
      </Section>
      {actions}
      <Section title={t('headerTitle')} hint={t('headerHint')}>
        <HeaderEditor
          rows={value.header}
          sources={SETTLEMENT_FIELDS}
          onChange={(header) => set({ header })}
        />
        <Checks
          legend={t('leaveTypes')}
          value={value.leaveTypes}
          options={setup.leaveTypes.map((l) => ({ value: l.code, label: l.name }))}
          onChange={(leaveTypes) => set({ leaveTypes })}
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
          choices={setup.lines.filter((l) => l.effect === 'earning')}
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
          choices={setup.lines.filter((l) => l.effect === 'deduction')}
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
        <TextField
          label={t('heldLabel')}
          value={value.heldLabel}
          onChange={(heldLabel) => set({ heldLabel })}
        />
        <TextField
          label={t('paidLabel')}
          hint={t('paidHint')}
          value={value.paidLabel}
          onChange={(paidLabel) => set({ paidLabel })}
        />
        <TextField
          label={t('recoverableLabel')}
          value={value.recoverableLabel}
          onChange={(recoverableLabel) => set({ recoverableLabel })}
        />
        <Checkbox
          label={tf('symbol')}
          checked={value.symbol}
          onCheckedChange={(on) => set({ symbol: on === true })}
        />
        <WordsFields value={value.words} onChange={(words) => set({ words })} />
        <Checkbox
          label={t('notes')}
          checked={value.notes}
          onCheckedChange={(on) => set({ notes: on === true })}
        />
      </Section>
      <Section title={t('signaturesTitle')} hint={t('signaturesHint')}>
        <ol className="flex flex-col gap-3" data-testid="signatures">
          {value.signatures.map((signature, i) => (
            <li key={i} className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <TextField
                  label={t('signature', { n: i + 1 })}
                  value={signature}
                  onChange={(next) => set({ signatures: replaced(value.signatures, i, next) })}
                />
              </div>
              <EntryActions
                name={signature || t('signature', { n: i + 1 })}
                index={i}
                count={value.signatures.length}
                onMove={(by) => set({ signatures: moved(value.signatures, i, by) })}
                onRemove={() => set({ signatures: removed(value.signatures, i) })}
              />
            </li>
          ))}
        </ol>
        {value.signatures.length < 4 && (
          <AddButton onClick={() => set({ signatures: [...value.signatures, ''] })}>
            {t('addSignature')}
          </AddButton>
        )}
      </Section>
      <PageSection value={value} onChange={set} />
      <IdentifierSection
        value={value.fullIdentifiers}
        onChange={(fullIdentifiers) => set({ fullIdentifiers })}
      />
    </>
  );
}
