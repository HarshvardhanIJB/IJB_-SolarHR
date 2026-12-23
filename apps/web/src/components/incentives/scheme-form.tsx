'use client';

import { Checkbox, DatePicker, Field, Input, Select, Textarea } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { Kind } from '@solarhr/module-incentives/client';
// A type only: nothing of the server module reaches the browser.
import type { SchemeSpec } from '@solarhr/module-incentives';

/*
 * The fields of one scheme version, for the kind chosen. Tables (thresholds, slabs, roles) are typed
 * one row to a line; the server checks every value again and says what is wrong in words.
 */

export interface FormState {
  measureKey: string;
  eligibleDepartments: string;
  eligibleGrades: string;
  eligibleDesignations: string;
  eligiblePeople: string;
  noticeEligible: boolean;
  rounding: string;
  capPerCycle: string;
  capPerYear: string;
  capYear: string;
  cycle: string;
  cycleAnchor: string | null;
  payComponent: string;
  personPart: string;
  cutoffDay: string;
  shortCycle: string;
  baseAmount: string;
  targetValue: string;
  thresholds: string;
  slabs: string;
  slabMode: string;
  dealBasis: string;
  dealAmount: string;
  dealShare: string;
  milestoneAmount: string;
  roleShares: string;
  referralAmount: string;
  referralDays: string;
  retentionAmount: string;
  retentionUntil: string | null;
  clawbackDays: string;
}

export const EMPTY_FORM: FormState = {
  measureKey: '',
  eligibleDepartments: '',
  eligibleGrades: '',
  eligibleDesignations: '',
  eligiblePeople: '',
  noticeEligible: false,
  rounding: 'nearest',
  capPerCycle: '0',
  capPerYear: '0',
  capYear: 'fy',
  cycle: 'biweekly',
  cycleAnchor: null,
  payComponent: 'incentive',
  personPart: 'by_day',
  cutoffDay: '1',
  shortCycle: 'prorate',
  baseAmount: '',
  targetValue: '0',
  thresholds: '',
  slabs: '',
  slabMode: 'within_slab',
  dealBasis: 'share_of_value',
  dealAmount: '0',
  dealShare: '0',
  milestoneAmount: '',
  roleShares: '',
  referralAmount: '',
  referralDays: '90',
  retentionAmount: '',
  retentionUntil: null,
  clawbackDays: '180',
};

const lines = (text: string): string[][] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split(',').map((c) => c.trim()));

/** The spec a form says, or null while a table line cannot be read. */
export function formToSpec(kind: Kind, f: FormState): SchemeSpec | null {
  if (!f.cycleAnchor) return null;
  const spec: SchemeSpec = {
    measureKey: f.measureKey.trim(),
    eligibleDepartments: f.eligibleDepartments,
    eligibleGrades: f.eligibleGrades,
    eligibleDesignations: f.eligibleDesignations,
    eligiblePeople: f.eligiblePeople,
    noticeEligible: f.noticeEligible,
    rounding: f.rounding as SchemeSpec['rounding'],
    capPerCycle: f.capPerCycle.trim() || '0',
    capPerYear: f.capPerYear.trim() || '0',
    capYear: f.capYear as SchemeSpec['capYear'],
    cycle: f.cycle as SchemeSpec['cycle'],
    cycleAnchor: f.cycleAnchor,
    payComponent: f.payComponent.trim(),
  };
  if (kind === 'target' || kind === 'slab') {
    spec.personPart = f.personPart as 'by_day' | 'cutoff';
    spec.cutoffDay = Number(f.cutoffDay) || 1;
    spec.shortCycle = f.shortCycle as 'prorate' | 'full';
  }
  if (kind === 'target') {
    spec.baseAmount = f.baseAmount.trim();
    spec.targetValue = f.targetValue.trim() || '0';
    spec.thresholds = lines(f.thresholds).map(([up, pay]) => ({
      upTo: !up || up === 'any' ? null : up,
      payout: pay ?? '',
    }));
  }
  if (kind === 'slab') {
    spec.slabMode = f.slabMode as 'all_units' | 'within_slab';
    spec.slabs = lines(f.slabs).map(([up, rate]) => ({
      upTo: !up || up === 'any' ? null : up,
      rate: rate ?? '',
    }));
  }
  if (kind === 'deal') {
    spec.dealBasis = f.dealBasis as 'fixed' | 'share_of_value';
    spec.dealAmount = f.dealAmount.trim() || '0';
    spec.dealShare = f.dealShare.trim() || '0';
  }
  if (kind === 'milestone') {
    spec.milestoneAmount = f.milestoneAmount.trim();
    spec.roleShares = lines(f.roleShares).map(([role, bps]) => ({
      role: role ?? '',
      bps: Number(bps),
    }));
  }
  if (kind === 'referral') {
    spec.referralAmount = f.referralAmount.trim();
    spec.referralDays = Number(f.referralDays);
  }
  if (kind === 'retention') {
    if (!f.retentionUntil) return null;
    spec.retentionAmount = f.retentionAmount.trim();
    spec.retentionUntil = f.retentionUntil;
    spec.clawbackDays = Number(f.clawbackDays);
  }
  return spec;
}

/** A stored version as the form that would make it, to start the next version from. */
export function specToForm(spec: SchemeSpec): FormState {
  return {
    ...EMPTY_FORM,
    measureKey: spec.measureKey,
    eligibleDepartments: spec.eligibleDepartments,
    eligibleGrades: spec.eligibleGrades,
    eligibleDesignations: spec.eligibleDesignations,
    eligiblePeople: spec.eligiblePeople,
    noticeEligible: spec.noticeEligible,
    rounding: spec.rounding,
    capPerCycle: spec.capPerCycle,
    capPerYear: spec.capPerYear,
    capYear: spec.capYear,
    cycle: spec.cycle,
    cycleAnchor: spec.cycleAnchor,
    payComponent: spec.payComponent,
    personPart: spec.personPart ?? 'by_day',
    cutoffDay: String(spec.cutoffDay ?? 1),
    shortCycle: spec.shortCycle ?? 'prorate',
    baseAmount: spec.baseAmount ?? '',
    targetValue: spec.targetValue ?? '0',
    thresholds: (spec.thresholds ?? []).map((r) => `${r.upTo ?? 'any'}, ${r.payout}`).join('\n'),
    slabs: (spec.slabs ?? []).map((r) => `${r.upTo ?? 'any'}, ${r.rate}`).join('\n'),
    slabMode: spec.slabMode ?? 'within_slab',
    dealBasis: spec.dealBasis ?? 'share_of_value',
    dealAmount: spec.dealAmount ?? '0',
    dealShare: spec.dealShare ?? '0',
    milestoneAmount: spec.milestoneAmount ?? '',
    roleShares: (spec.roleShares ?? []).map((r) => `${r.role}, ${r.bps}`).join('\n'),
    referralAmount: spec.referralAmount ?? '',
    referralDays: String(spec.referralDays ?? 90),
    retentionAmount: spec.retentionAmount ?? '',
    retentionUntil: spec.retentionUntil ?? null,
    clawbackDays: String(spec.clawbackDays ?? 180),
  };
}

export function SchemeFormFields({
  kind,
  value,
  onChange,
}: {
  kind: Kind;
  value: FormState;
  onChange: (next: FormState) => void;
}) {
  const t = useTranslations('incentives.form');
  const set = <K extends keyof FormState>(key: K, v: FormState[K]) =>
    onChange({ ...value, [key]: v });
  const text = (key: keyof FormState, label: string, hint?: string) => (
    <Field label={label} {...(hint ? { hint } : {})}>
      <Input
        value={String(value[key] ?? '')}
        onChange={(e) => set(key, e.target.value as never)}
        aria-label={label}
        data-testid={`scheme-${key}`}
      />
    </Field>
  );
  const choice = (key: keyof FormState, label: string, options: string[], prefix: string) => (
    <Field label={label}>
      <Select
        value={String(value[key])}
        onValueChange={(v) => set(key, v as never)}
        options={options.map((o) => ({ value: o, label: t(`${prefix}.${o}` as never) }))}
        aria-label={label}
      />
    </Field>
  );
  return (
    <div className="flex flex-col gap-4">
      {text('measureKey', t('measureKey'), t('measureKeyHint'))}
      <div className="grid gap-3 sm:grid-cols-2">
        {choice('cycle', t('cycle'), ['weekly', 'biweekly', 'monthly'], 'cycleOptions')}
        <Field label={t('cycleAnchor')} hint={t('cycleAnchorHint')}>
          <DatePicker
            value={value.cycleAnchor}
            onValueChange={(d) => set('cycleAnchor', d)}
            clearable={false}
            aria-label={t('cycleAnchor')}
          />
        </Field>
      </div>

      {kind === 'target' && (
        <>
          {text('baseAmount', t('baseAmount'), t('rupeesHint'))}
          {text('targetValue', t('targetValue'), t('targetValueHint'))}
          <Field label={t('thresholds')} hint={t('thresholdsHint')}>
            <Textarea
              rows={5}
              value={value.thresholds}
              onChange={(e) => set('thresholds', e.target.value)}
              aria-label={t('thresholds')}
              data-testid="scheme-thresholds"
            />
          </Field>
        </>
      )}
      {kind === 'slab' && (
        <>
          {choice('slabMode', t('slabMode'), ['all_units', 'within_slab'], 'slabModeOptions')}
          <Field label={t('slabs')} hint={t('slabsHint')}>
            <Textarea
              rows={5}
              value={value.slabs}
              onChange={(e) => set('slabs', e.target.value)}
              aria-label={t('slabs')}
              data-testid="scheme-slabs"
            />
          </Field>
        </>
      )}
      {kind === 'deal' && (
        <>
          {choice('dealBasis', t('dealBasis'), ['fixed', 'share_of_value'], 'dealBasisOptions')}
          {text('dealAmount', t('dealAmount'), t('rupeesHint'))}
          {text('dealShare', t('dealShare'), t('percentHint'))}
        </>
      )}
      {kind === 'milestone' && (
        <>
          {text('milestoneAmount', t('milestoneAmount'), t('rupeesHint'))}
          <Field label={t('roleShares')} hint={t('roleSharesHint')}>
            <Textarea
              rows={4}
              value={value.roleShares}
              onChange={(e) => set('roleShares', e.target.value)}
              aria-label={t('roleShares')}
              data-testid="scheme-roleShares"
            />
          </Field>
        </>
      )}
      {kind === 'referral' && (
        <>
          {text('referralAmount', t('referralAmount'), t('rupeesHint'))}
          {text('referralDays', t('referralDays'))}
        </>
      )}
      {kind === 'retention' && (
        <>
          {text('retentionAmount', t('retentionAmount'), t('rupeesHint'))}
          <Field label={t('retentionUntil')}>
            <DatePicker
              value={value.retentionUntil}
              onValueChange={(d) => set('retentionUntil', d)}
              clearable={false}
              aria-label={t('retentionUntil')}
            />
          </Field>
          {text('clawbackDays', t('clawbackDays'), t('clawbackHint'))}
        </>
      )}

      {(kind === 'target' || kind === 'slab') && (
        <div className="grid gap-3 sm:grid-cols-2">
          {choice('personPart', t('personPart'), ['by_day', 'cutoff'], 'personPartOptions')}
          {text('cutoffDay', t('cutoffDay'), t('cutoffDayHint'))}
          {choice('shortCycle', t('shortCycle'), ['prorate', 'full'], 'shortCycleOptions')}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {text('capPerCycle', t('capPerCycle'), t('capHint'))}
        {text('capPerYear', t('capPerYear'), t('capHint'))}
        {choice('capYear', t('capYear'), ['fy', 'calendar'], 'capYearOptions')}
        {choice('rounding', t('rounding'), ['nearest', 'down', 'up'], 'roundingOptions')}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {text('eligibleDepartments', t('departments'), t('codesHint'))}
        {text('eligibleGrades', t('grades'), t('codesHint'))}
        {text('eligibleDesignations', t('designations'), t('codesHint'))}
        {text('eligiblePeople', t('people'), t('peopleHint'))}
      </div>
      <Checkbox
        label={t('noticeEligible')}
        checked={value.noticeEligible}
        onCheckedChange={(v) => set('noticeEligible', v === true)}
      />
      {text('payComponent', t('payComponent'), t('payComponentHint'))}
    </div>
  );
}
