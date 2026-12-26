'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, type SettingsData } from './hooks';

type Kind = 'department' | 'grade' | 'position';

/** Who fills timesheets, how a week is laid out, and when reminders go. */
export function SettingsPage() {
  const t = useTranslations('timesheets.settings');
  const errorText = useErrorText();
  const settings = trpc.timesheets.settings.get.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  return (
    <Page width="reading">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="mt-6 flex flex-col gap-4">
        {settings.isError && <LoadError query={settings} title={errorText(settings.error)} />}
        {settings.isLoadingError ? null : !settings.data ? (
          <Skeleton className="h-72" rounded="card" />
        ) : (
          <SettingsForm data={settings.data} />
        )}
      </div>
    </Page>
  );
}

function SettingsForm({ data }: { data: SettingsData }) {
  const t = useTranslations('timesheets.settings');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [fillers, setFillers] = useState(data.fillers);
  const [form, setForm] = useState({
    weekStartDay: String(data.weekStartDay),
    maxHours: String(data.maxDayMinutes / 60),
    tolerance: String(data.toleranceMinutes / 60),
    remindAfterDays: String(data.remindAfterDays),
    remindApproverAfterDays: String(data.remindApproverAfterDays),
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = trpc.timesheets.settings.save.useMutation({
    onSuccess: async () => {
      toast({ title: t('saved'), tone: 'positive' });
      await utils.timesheets.invalidate();
    },
  });
  const has = (kind: Kind, targetId: string) =>
    fillers.some((f) => f.kind === kind && f.targetId === targetId);
  const toggle = (kind: Kind, targetId: string, on: boolean) =>
    setFillers((list) =>
      on
        ? [...list, { kind, targetId }]
        : list.filter((f) => !(f.kind === kind && f.targetId === targetId)),
    );
  const group = (kind: Kind, label: string, options: { id: string; name: string }[]) => (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-callout">{label}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <Checkbox
            key={o.id}
            label={o.name}
            checked={has(kind, o.id)}
            onCheckedChange={(on) => toggle(kind, o.id, on === true)}
          />
        ))}
      </div>
    </fieldset>
  );
  const number = (key: keyof typeof form, label: string) => (
    <Field label={label}>
      <Input
        inputMode="decimal"
        autoComplete="off"
        value={form[key]}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </Field>
  );
  return (
    <>
      <Card padding="md" className="flex flex-col gap-4">
        <h2 className="text-headline">{t('who')}</h2>
        <p className="text-caption text-text-2">{t('whoHint')}</p>
        {group('department', t('departments'), data.options.departments)}
        {group('grade', t('grades'), data.options.grades)}
        {group('position', t('positions'), data.options.positions)}
      </Card>
      <Card padding="md" className="flex flex-col gap-3">
        <Field label={t('weekStart')} hint={data.weekStartFixed ? t('weekStartFixed') : undefined}>
          <Select
            disabled={data.weekStartFixed}
            value={form.weekStartDay}
            onValueChange={(weekStartDay) => set({ weekStartDay })}
            options={[1, 2, 3, 4, 5, 6, 7].map((n) => ({
              value: String(n),
              label: t(`days.d${n}` as never),
            }))}
          />
        </Field>
        {number('maxHours', t('maxHours'))}
        {number('tolerance', t('tolerance'))}
        {number('remindAfterDays', t('remindAfter'))}
        {number('remindApproverAfterDays', t('remindApprover'))}
      </Card>
      {save.isError ? <Banner tone="negative" title={errorText(save.error)} /> : null}
      <div className="flex justify-end">
        <Button
          variant="primary"
          loading={save.isPending}
          onClick={() =>
            save.mutate({
              weekStartDay: Number(form.weekStartDay),
              maxDayMinutes: Math.round(Number(form.maxHours) * 60),
              toleranceMinutes: Math.round(Number(form.tolerance) * 60),
              remindAfterDays: Number(form.remindAfterDays),
              remindApproverAfterDays: Number(form.remindApproverAfterDays),
              fillers,
            })
          }
        >
          {t('save')}
        </Button>
      </div>
    </>
  );
}
