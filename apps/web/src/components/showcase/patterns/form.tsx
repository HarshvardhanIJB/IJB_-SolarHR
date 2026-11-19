'use client';

import {
  AutosaveStatus,
  Field,
  FormSection,
  Input,
  MoneyInput,
  Page,
  PageHeader,
  Select,
  Switch,
  Textarea,
  type AutosaveState,
  type Paise,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

export function FormPattern() {
  const t = useTranslations('showcase.pat.form');
  const [state, setState] = useState<AutosaveState>('idle');
  const [name, setName] = useState('Sunridge Solar Pvt Ltd');
  const [limit, setLimit] = useState<Paise | null>(5_000_00n);
  const [weekStart, setWeekStart] = useState('monday');
  const [autoApprove, setAutoApprove] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const initial = useRef<string | null>(null);
  const nameError = name.trim().length < 3 ? t('nameError') : undefined;

  useEffect(() => {
    const snapshot = JSON.stringify([name, String(limit), weekStart, autoApprove]);
    initial.current ??= snapshot;
    if (snapshot === initial.current) return;
    if (nameError) return;
    setState('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('saved'), 700);
    return () => clearTimeout(timer.current);
  }, [name, limit, weekStart, autoApprove, nameError]);

  return (
    <Page width="content">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={<AutosaveStatus state={state} />}
      />
      <div className="rounded-hero border border-border bg-surface px-6 py-8 shadow-card md:px-10">
        <FormSection title={t('company')} description={t('companyHint')}>
          <Field label={t('legalName')} error={nameError} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('address')} optionalLabel={t('optional')}>
            <Textarea rows={3} defaultValue={t('addressValue')} />
          </Field>
        </FormSection>
        <FormSection title={t('time')} description={t('timeHint')}>
          <Field label={t('weekStart')}>
            <Select
              value={weekStart}
              onValueChange={setWeekStart}
              options={[
                { value: 'monday', label: t('monday') },
                { value: 'sunday', label: t('sunday') },
              ]}
            />
          </Field>
          <Switch
            label={t('autoApprove')}
            description={t('autoApproveHint')}
            checked={autoApprove}
            onCheckedChange={setAutoApprove}
          />
        </FormSection>
        <FormSection title={t('expenses')} description={t('expensesHint')}>
          <Field label={t('limit')} hint={t('limitHint')}>
            <MoneyInput value={limit} onValueChange={setLimit} />
          </Field>
        </FormSection>
      </div>
    </Page>
  );
}
