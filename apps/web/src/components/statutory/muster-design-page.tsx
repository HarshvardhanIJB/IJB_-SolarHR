'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Field,
  IconButton,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import {
  MUSTER_DATE_FORMATS,
  MUSTER_DAY_HEADINGS,
  MUSTER_FORMAT,
  MUSTER_MONTH_FORMATS,
  MUSTER_PAPERS,
  MUSTER_PARAMETERS,
  MUSTER_SOURCES,
  MUSTER_STATUSES,
  validateMusterLayout,
  type MusterColumn,
  type MusterLayout,
  type MusterParameter,
  type MusterSource,
} from '@solarhr/module-statutory/client';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, useStatutoryAccess } from './hooks';
import { useMusterChoice } from './muster-choice';
import { MusterSheet } from './muster-table';
import { ComplianceNav } from './section-nav';

/** A column as it is typed: lists are text until the layout is read from them. */
interface Row {
  id: number;
  source: MusterSource;
  heading: string;
  leaveTypes: string;
  codes: string;
  field: string;
  carry: boolean;
  manager: boolean;
}

interface Draft {
  key: string;
  name: string;
  layout: Omit<MusterLayout, 'columns' | 'legend'>;
  legendHeading: string;
  legendCodes: string;
  columns: Row[];
}

const list = (text: string) =>
  text
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** "SL, CL, HF:0.5" → each code with how much one day of it adds. */
const codeList = (text: string) =>
  list(text).map((entry) => {
    const [code, weight] = entry.split(':');
    const n = Number(weight ?? '1');
    return { code: code!.trim(), weight: Number.isFinite(n) ? n : 1 };
  });
const codeText = (codes: MusterColumn['codes']) =>
  (codes ?? []).map((c) => (c.weight === 1 ? c.code : `${c.code}:${c.weight}`)).join(', ');

let nextId = 1;
const toRow = (c: MusterColumn): Row => ({
  id: nextId++,
  source: c.source,
  heading: c.heading,
  leaveTypes: (c.leaveTypes ?? []).join(', '),
  codes: codeText(c.codes),
  field: c.field ?? '',
  carry: c.carry ?? false,
  manager: c.fallback === 'reporting_manager',
});

const toColumn = (r: Row): MusterColumn => ({
  source: r.source,
  heading: r.heading.trim(),
  ...(r.source.startsWith('leave_') && r.source !== 'leave_without_pay' && list(r.leaveTypes).length
    ? { leaveTypes: list(r.leaveTypes) }
    : {}),
  ...(r.source === 'total' ? { codes: codeList(r.codes) } : {}),
  ...(r.source === 'note'
    ? {
        field: r.field.trim(),
        carry: r.carry,
        ...(r.manager ? { fallback: 'reporting_manager' as const } : {}),
      }
    : {}),
});

const layoutOf = (d: Draft): MusterLayout => ({
  ...d.layout,
  legend: { heading: d.legendHeading.trim(), codes: list(d.legendCodes) },
  columns: d.columns.map(toColumn),
});

export function MusterDesignPage() {
  const t = useTranslations('statutory.musterDesign');
  const access = useStatutoryAccess();
  const errorText = useErrorText();
  const layouts = trpc.muster.layouts.useQuery(undefined, { retry: false });
  const current = (layouts.data ?? []).filter((l) => l.current);
  const [picked, setPicked] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const choice = useMusterChoice();
  const key = picked ?? current[0]?.key ?? 'new';

  const starter = (): Draft => ({
    key: '',
    name: '',
    legendHeading: t('starter.legend'),
    legendCodes: '',
    layout: {
      format: MUSTER_FORMAT,
      titleLines: [t('starter.title')],
      documentNumber: '',
      revisionNumber: '',
      paper: 'A3',
      parameters: MUSTER_PARAMETERS.map((source) => ({
        source,
        label: t(`parameters.${source}`),
      })),
      dateFormat: 'DD-MMM-YY',
      dayHeading: 'DD-MMM',
      monthFormat: 'MMM-YY',
      payrollDays: { basis: 'cycle' },
      statusWords: {
        live: t('statuses.live'),
        resigned: t('statuses.resigned'),
        contract_end: t('statuses.contract_end'),
        left: t('statuses.left'),
        not_joined: t('statuses.not_joined'),
      },
      provisionalText: t('starter.provisional'),
    },
    columns: (['serial', 'employee_code', 'name', 'days', 'payable'] as const).map((source) =>
      toRow({ source, heading: source === 'days' ? '' : t(`sources.${source}`) }),
    ),
  });
  const saved = current.find((l) => l.key === key);
  const loaded = (): Draft | null => {
    if (!layouts.data) return null;
    if (!saved) return starter();
    const { columns, legend, ...layout } = saved.definition;
    return {
      key: saved.key,
      name: saved.name,
      layout,
      legendHeading: legend.heading,
      legendCodes: legend.codes.join(', '),
      columns: columns.map(toRow),
    };
  };
  // The saved version is read into the form once, when it arrives or another one is chosen.
  if (draft === null && layouts.data) setDraft(loaded());

  const utils = trpc.useUtils();
  const preview = trpc.muster.tryLayout.useMutation({
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const save = trpc.muster.saveLayout.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.muster.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (access.ready && !access.musterLayout)
    return (
      <Page>
        <PageHeader title={t('title')} subtitle={t('subtitle')} tabs={<ComplianceNav inHeader />} />
        <Banner tone="info" title={t('noAccess')} />
      </Page>
    );

  const change = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const layout = (patch: Partial<Draft['layout']>) =>
    setDraft((d) => (d ? { ...d, layout: { ...d.layout, ...patch } } : d));
  const column = (id: number, patch: Partial<Row>) =>
    setDraft((d) =>
      d ? { ...d, columns: d.columns.map((c) => (c.id === id ? { ...c, ...patch } : c)) } : d,
    );
  const move = (index: number, by: -1 | 1) =>
    setDraft((d) => {
      if (!d) return d;
      const columns = [...d.columns];
      const [row] = columns.splice(index, 1);
      columns.splice(index + by, 0, row!);
      return { ...d, columns };
    });
  const problems = draft ? validateMusterLayout(layoutOf(draft)) : [];
  const keyOk = draft ? /^[a-z][a-z0-9_]{1,40}$/.test(draft.key) : false;

  const text = (label: string, value: string, set: (v: string) => void, max = 60) => (
    <Field label={label}>
      <Input value={value} maxLength={max} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  const select = <V extends string>(
    label: string,
    value: V,
    options: readonly V[],
    set: (v: V) => void,
  ) => (
    <Field label={label}>
      <Select
        aria-label={label}
        value={value}
        onValueChange={(v) => set(v as V)}
        options={options.map((o) => ({ value: o, label: o }))}
      />
    </Field>
  );

  return (
    <Page width="full">
      <PageHeader title={t('title')} subtitle={t('subtitle')} tabs={<ComplianceNav inHeader />} />
      <p className="mb-4">
        <Link
          href="/staff/compliance/muster"
          className="text-callout text-accent-ink underline-offset-2 hover:underline"
        >
          {t('back')}
        </Link>
      </p>
      {layouts.isLoading && <Skeleton className="h-64" rounded="card" />}
      {layouts.isError && <LoadError query={layouts} title={errorText(layouts.error)} />}
      {draft && (
        <div className="flex flex-col gap-6">
          <Card padding="md">
            <div className="grid gap-4 md:grid-cols-3">
              <Field label={t('layout')}>
                <Select
                  aria-label={t('layout')}
                  value={key}
                  onValueChange={(v) => {
                    setPicked(v);
                    setDraft(null);
                    preview.reset();
                  }}
                  options={[
                    ...current.map((l) => ({
                      value: l.key,
                      label: t('layoutVersion', { name: l.name, n: l.version }),
                    })),
                    { value: 'new', label: t('newLayout') },
                  ]}
                />
              </Field>
              {text(t('name'), draft.name, (name) => change({ name }), 80)}
              <Field label={t('key')} hint={t('keyHint')}>
                <Input
                  value={draft.key}
                  maxLength={41}
                  disabled={Boolean(saved)}
                  onChange={(e) => change({ key: e.target.value })}
                />
              </Field>
            </div>
          </Card>
          <Card padding="md">
            <CardHeader title={t('header')} />
            <div className="grid gap-4 md:grid-cols-2">
              {text(
                t('titleLine', { n: 1 }),
                draft.layout.titleLines[0] ?? '',
                (v) =>
                  layout({ titleLines: [v, draft.layout.titleLines[1] ?? ''].filter(Boolean) }),
                120,
              )}
              {text(
                t('titleLine', { n: 2 }),
                draft.layout.titleLines[1] ?? '',
                (v) =>
                  layout({ titleLines: [draft.layout.titleLines[0] ?? '', v].filter(Boolean) }),
                120,
              )}
              {text(t('documentNumber'), draft.layout.documentNumber, (documentNumber) =>
                layout({ documentNumber }),
              )}
              {text(t('revisionNumber'), draft.layout.revisionNumber, (revisionNumber) =>
                layout({ revisionNumber }),
              )}
              {select(t('paper'), draft.layout.paper, MUSTER_PAPERS, (paper) => layout({ paper }))}
              {select(t('dateFormat'), draft.layout.dateFormat, MUSTER_DATE_FORMATS, (dateFormat) =>
                layout({ dateFormat }),
              )}
              {select(t('dayHeading'), draft.layout.dayHeading, MUSTER_DAY_HEADINGS, (dayHeading) =>
                layout({ dayHeading }),
              )}
              {select(
                t('monthFormat'),
                draft.layout.monthFormat,
                MUSTER_MONTH_FORMATS,
                (monthFormat) => layout({ monthFormat }),
              )}
              <Field label={t('payrollDays')} hint={t('payrollDaysHint')}>
                <Input
                  inputMode="numeric"
                  value={
                    draft.layout.payrollDays.basis === 'fixed'
                      ? String(draft.layout.payrollDays.days ?? '')
                      : ''
                  }
                  placeholder={t('cycleDays')}
                  maxLength={2}
                  onChange={(e) => {
                    const days = Number(e.target.value.replace(/\D/g, ''));
                    layout({
                      payrollDays:
                        days >= 1 && days <= 31 ? { basis: 'fixed', days } : { basis: 'cycle' },
                    });
                  }}
                />
              </Field>
              {text(
                t('provisionalText'),
                draft.layout.provisionalText,
                (provisionalText) => layout({ provisionalText }),
                120,
              )}
            </div>
          </Card>
          <Card padding="md">
            <CardHeader title={t('parameterBlock')} />
            <div className="grid gap-4 md:grid-cols-2">
              {MUSTER_PARAMETERS.map((source: MusterParameter) => (
                <Field key={source} label={t(`parameters.${source}`)}>
                  <Input
                    value={draft.layout.parameters.find((p) => p.source === source)?.label ?? ''}
                    placeholder={t('notShown')}
                    maxLength={60}
                    onChange={(e) =>
                      layout({
                        parameters: MUSTER_PARAMETERS.flatMap((other) => {
                          const label =
                            other === source
                              ? e.target.value
                              : draft.layout.parameters.find((p) => p.source === other)?.label;
                          return label ? [{ source: other, label }] : [];
                        }),
                      })
                    }
                  />
                </Field>
              ))}
            </div>
          </Card>
          <Card padding="md">
            <CardHeader title={t('words')} />
            <div className="grid gap-4 md:grid-cols-3">
              {MUSTER_STATUSES.map((status) => (
                <Field key={status} label={t(`statuses.${status}`)}>
                  <Input
                    value={draft.layout.statusWords[status]}
                    maxLength={30}
                    onChange={(e) =>
                      layout({
                        statusWords: { ...draft.layout.statusWords, [status]: e.target.value },
                      })
                    }
                  />
                </Field>
              ))}
              {text(t('legendHeading'), draft.legendHeading, (legendHeading) =>
                change({ legendHeading }),
              )}
              <Field label={t('legendCodes')} hint={t('legendCodesHint')}>
                <Input
                  value={draft.legendCodes}
                  onChange={(e) => change({ legendCodes: e.target.value })}
                />
              </Field>
            </div>
          </Card>
          <Card padding="md">
            <CardHeader title={t('columns')} />
            <ul className="divide-y divide-border" data-testid="muster-columns">
              {draft.columns.map((c, i) => (
                <li
                  key={c.id}
                  className="flex flex-wrap items-end gap-3 py-3"
                  data-testid="muster-column"
                  data-source={c.source}
                >
                  <p className="w-40 shrink-0 text-callout font-medium">
                    {t(`sources.${c.source}`)}
                  </p>
                  {c.source !== 'days' && (
                    <Field label={t('heading')}>
                      <Input
                        aria-label={t('headingFor', { n: i + 1 })}
                        value={c.heading}
                        maxLength={60}
                        onChange={(e) => column(c.id, { heading: e.target.value })}
                      />
                    </Field>
                  )}
                  {(c.source === 'leave_opening' ||
                    c.source === 'leave_credited' ||
                    c.source === 'leave_taken' ||
                    c.source === 'leave_encashment' ||
                    c.source === 'leave_other' ||
                    c.source === 'leave_closing') && (
                    <Field label={t('leaveTypes')} hint={t('leaveTypesHint')}>
                      <Input
                        value={c.leaveTypes}
                        onChange={(e) => column(c.id, { leaveTypes: e.target.value })}
                      />
                    </Field>
                  )}
                  {c.source === 'total' && (
                    <Field label={t('totalCodes')} hint={t('totalCodesHint')}>
                      <Input
                        value={c.codes}
                        onChange={(e) => column(c.id, { codes: e.target.value })}
                      />
                    </Field>
                  )}
                  {c.source === 'note' && (
                    <>
                      <Field label={t('field')} hint={t('fieldHint')}>
                        <Input
                          value={c.field}
                          maxLength={30}
                          onChange={(e) => column(c.id, { field: e.target.value })}
                        />
                      </Field>
                      <Checkbox
                        label={t('carry')}
                        checked={c.carry}
                        onCheckedChange={(v) => column(c.id, { carry: v === true })}
                      />
                      <Checkbox
                        label={t('manager')}
                        checked={c.manager}
                        onCheckedChange={(v) => column(c.id, { manager: v === true })}
                      />
                    </>
                  )}
                  <div className="ml-auto flex gap-1">
                    <IconButton
                      size="sm"
                      label={t('up', { n: i + 1 })}
                      icon={<ArrowUp />}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    />
                    <IconButton
                      size="sm"
                      label={t('down', { n: i + 1 })}
                      icon={<ArrowDown />}
                      disabled={i === draft.columns.length - 1}
                      onClick={() => move(i, 1)}
                    />
                    <IconButton
                      size="sm"
                      label={t('remove', { n: i + 1 })}
                      icon={<Trash2 />}
                      onClick={() =>
                        change({ columns: draft.columns.filter((x) => x.id !== c.id) })
                      }
                    />
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-3 w-full sm:w-72">
              <Select
                aria-label={t('addColumn')}
                value=""
                placeholder={t('addColumn')}
                onValueChange={(v) => {
                  const source = v as MusterSource;
                  change({
                    columns: [
                      ...draft.columns,
                      toRow({
                        source,
                        heading: source === 'days' ? '' : t(`sources.${source}`),
                      }),
                    ],
                  });
                }}
                options={MUSTER_SOURCES.map((s) => ({ value: s, label: t(`sources.${s}`) }))}
              />
            </div>
          </Card>
          {problems.map((problem) => (
            <Banner key={problem} tone="warning" title={t(`problems.${problem}`)} />
          ))}
          <div className="flex flex-wrap items-end gap-4">
            {choice.fields}
            <Button
              loading={preview.isPending}
              disabled={problems.length > 0 || !choice.periodId}
              onClick={() =>
                preview.mutate({
                  legalEntityId: choice.entityId,
                  periodId: choice.periodId,
                  definition: { ...layoutOf(draft) },
                })
              }
              data-testid="preview-layout"
            >
              {t('preview')}
            </Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={problems.length > 0 || !keyOk || draft.name.trim().length < 2}
              onClick={() => {
                setPicked(draft.key);
                save.mutate({
                  key: draft.key,
                  name: draft.name,
                  definition: { ...layoutOf(draft) },
                });
              }}
              data-testid="save-layout"
            >
              {t('save')}
            </Button>
          </div>
          {preview.data && (
            <>
              {preview.data.unknownCodes.length > 0 && (
                <Banner tone="warning" title={t('unknownCodesTitle')}>
                  {t('unknownCodes', { codes: preview.data.unknownCodes.join(', ') })}
                </Banner>
              )}
              <MusterSheet view={preview.data} />
            </>
          )}
        </div>
      )}
    </Page>
  );
}
