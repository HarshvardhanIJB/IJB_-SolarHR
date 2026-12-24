'use client';

import { Banner, DatePicker, Field, Input, Select } from '@solarhr/ui';
import { MATERNITY_CASES } from '@solarhr/module-leave/client';
import { useLocale, useTranslations } from 'next-intl';
import { errorKeyText, formatDay, toDays, type Preview } from './hooks';

/* What the rules of a type ask on a request, and the refusals in words. */

export interface RuleValues {
  eventDate: string;
  relation: string;
  caseCode: string;
  toldDate: string;
  toldTime: string;
  toldNote: string;
}

export const NO_RULE_VALUES: RuleValues = {
  eventDate: '',
  relation: '',
  caseCode: '',
  toldDate: '',
  toldTime: '',
  toldNote: '',
};

/** The part of a request's input these fields give. */
export function ruleInput(values: RuleValues) {
  const told = values.toldDate !== '' && /^\d{2}:\d{2}$/.test(values.toldTime);
  return {
    eventDate: values.eventDate || null,
    relation: values.relation || null,
    caseCode: values.caseCode || null,
    toldAt: told ? `${values.toldDate}T${values.toldTime}` : null,
    toldNote: values.toldNote || null,
  };
}

export function RuleFields({
  asks,
  values,
  today,
  onChange,
}: {
  asks: Preview['asks'];
  values: RuleValues;
  today: string;
  onChange: (values: RuleValues) => void;
}) {
  const t = useTranslations('leave.ruleFields');
  const set = (patch: Partial<RuleValues>) => onChange({ ...values, ...patch });
  const asked =
    asks.maternityCases ||
    asks.eventDate ||
    asks.toldManager ||
    asks.relations.length > 0 ||
    asks.certificates.length > 0;
  // Nothing asked: nothing in the form, not even the space it would take.
  if (!asked) return null;
  return (
    <div className="flex flex-col gap-4">
      {asks.maternityCases && (
        <Field label={t('case')}>
          <Select
            aria-label={t('case')}
            value={values.caseCode}
            placeholder={t('pick')}
            onValueChange={(v) => set({ caseCode: v })}
            options={MATERNITY_CASES.map((c) => ({ value: c, label: t(`cases.${c}`) }))}
          />
        </Field>
      )}
      {asks.relations.length > 0 && (
        <Field label={t('relation')}>
          <Select
            aria-label={t('relation')}
            value={values.relation}
            placeholder={t('pick')}
            onValueChange={(v) => set({ relation: v })}
            options={asks.relations.map((r) => ({ value: r, label: r }))}
          />
        </Field>
      )}
      {asks.eventDate && (
        <Field label={t('eventDate')} hint={t('eventDateHint')}>
          <DatePicker
            value={values.eventDate || null}
            today={today}
            onValueChange={(d) => set({ eventDate: d ?? '' })}
          />
        </Field>
      )}
      {asks.toldManager && (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-callout font-medium">{t('told')}</legend>
          <p className="text-callout text-text-2">{t('toldHint')}</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('toldDate')}>
              <DatePicker
                value={values.toldDate || null}
                max={today}
                today={today}
                onValueChange={(d) => set({ toldDate: d ?? '' })}
              />
            </Field>
            <Field label={t('toldTime')}>
              <Input
                type="time"
                value={values.toldTime}
                onChange={(e) => set({ toldTime: e.target.value })}
              />
            </Field>
          </div>
          <Field label={t('toldNote')}>
            <Input
              value={values.toldNote}
              maxLength={200}
              onChange={(e) => set({ toldNote: e.target.value })}
            />
          </Field>
        </fieldset>
      )}
      {asks.certificates.length > 0 && (
        <p className="text-callout text-text-2">
          {t('certificates', { names: asks.certificates.join(', ') })}
        </p>
      )}
    </div>
  );
}

/** A refusal's figures as words read them: thousandths as days, dates as dates. */
export function refusalParams(
  params: Record<string, number | string>,
  locale: string,
): Record<string, number | string> {
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => {
      if (key.endsWith('Milli')) return [key, toDays(Number(value))];
      if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return [key, formatDay(value, locale, 'full')];
      }
      return [key, value];
    }),
  );
}

export function Refusals({ problems }: { problems: Preview['problems'] }) {
  const te = useTranslations('leave.errors');
  const locale = useLocale();
  return (
    <>
      {problems.map((problem) => {
        // A balance refusal also says how many days short the request is.
        const code =
          problem.code === 'errors.leave.insufficient' && problem.params.shortMilli !== undefined
            ? 'errors.leave.insufficientShort'
            : problem.code;
        return (
          <div key={problem.code} className="mt-3" data-testid="refusal">
            <Banner
              tone="warning"
              title={errorKeyText(te, code, refusalParams(problem.params, locale))}
            />
          </div>
        );
      })}
    </>
  );
}
