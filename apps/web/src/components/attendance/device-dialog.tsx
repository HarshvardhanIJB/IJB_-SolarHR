'use client';

import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Field,
  Input,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import {
  DEVICE_LOG_FORMATS,
  LOG_DATE_FORMATS,
  LOG_DELIMITERS,
  splitLogLine,
  type LogFormat,
} from '@solarhr/module-attendance/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, type DeviceRow } from './hooks';

const NONE = 'none';
const CUSTOM = 'custom';
const RULES = ['alternate', 'first_last', 'file'] as const;

/** A device's site, clock and, column by column, how its log file is read. */
export function DeviceDialog({
  device,
  onClose,
}: {
  device: DeviceRow | null;
  onClose: () => void;
}) {
  const t = useTranslations('attendance.devices.form');
  const errorText = useErrorText();
  const sites = trpc.devices.sites.useQuery(undefined, { retry: false });
  const utils = trpc.useUtils();
  const first = DEVICE_LOG_FORMATS[0]!;
  const [name, setName] = useState(device?.name ?? '');
  const [site, setSite] = useState(device?.locationId ?? '');
  const [zone, setZone] = useState(device?.timeZone ?? '');
  const [format, setFormat] = useState(device?.format ?? first.key);
  const [def, setDef] = useState<LogFormat>(device?.definition ?? first.definition);
  const [inText, setInText] = useState(def.inValues.join(', '));
  const [outText, setOutText] = useState(def.outValues.join(', '));
  const [rule, setRule] = useState<(typeof RULES)[number]>(device?.directionRule ?? 'alternate');
  const [repeat, setRepeat] = useState(String(device?.repeatSeconds ?? 60));
  const [other, setOther] = useState(String(device?.otherPunchSeconds ?? 300));
  const [active, setActive] = useState(device?.active ?? true);
  const [sample, setSample] = useState<string[]>([]);
  const save = trpc.devices.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.devices.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const chosen = site || sites.data?.[0]?.id || '';
  const timeZone = zone || sites.data?.[0]?.timeZone || '';
  const values = (text: string) =>
    text
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  const change = (patch: Partial<LogFormat>) => {
    setDef((was) => ({ ...was, ...patch }));
    setFormat(CUSTOM);
  };
  const start = (key: string) => {
    setFormat(key);
    const entry = DEVICE_LOG_FORMATS.find((f) => f.key === key);
    if (!entry) return;
    setDef(entry.definition);
    setInText(entry.definition.inValues.join(', '));
    setOutText(entry.definition.outValues.join(', '));
  };
  const rows = sample.map((line) => splitLogLine(line, def.delimiter));
  const width = Math.min(
    40,
    Math.max(
      5,
      def.userColumn + 1,
      def.dateColumn + 1,
      (def.timeColumn ?? 0) + 1,
      (def.directionColumn ?? 0) + 1,
      ...rows.map((r) => r.length),
    ),
  );
  const columns = Array.from({ length: width }, (_, i) => ({
    value: String(i),
    label: t('column', { n: i + 1 }),
  }));
  const columnSelect = (
    label: string,
    value: number | null,
    onChange: (next: number | null) => void,
    none?: string,
    hint?: string,
  ) => (
    <Field label={label} {...(hint ? { hint } : {})}>
      <Select
        aria-label={label}
        value={value === null ? NONE : String(value)}
        onValueChange={(v) => onChange(v === NONE ? null : Number(v))}
        options={none ? [{ value: NONE, label: none }, ...columns] : columns}
      />
    </Field>
  );
  const unverified = !DEVICE_LOG_FORMATS.find((f) => f.key === format)?.verified;
  // Reads already waiting were taken from the old column: their ids will match nobody.
  const strands =
    device !== null && device.waiting > 0 && def.userColumn !== device.definition.userColumn;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={device ? t('editTitle') : t('addTitle')}
        size="lg"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={
                name.trim().length < 2 ||
                !chosen ||
                !timeZone ||
                !/^\d+$/.test(repeat) ||
                !/^\d+$/.test(other)
              }
              onClick={() =>
                save.mutate({
                  ...(device ? { id: device.id } : {}),
                  name: name.trim(),
                  locationId: chosen,
                  timeZone: timeZone.trim(),
                  format,
                  definition: { ...def, inValues: values(inText), outValues: values(outText) },
                  directionRule: rule,
                  repeatSeconds: Number(repeat),
                  otherPunchSeconds: Number(other),
                  active,
                })
              }
              data-testid="device-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        {sites.isLoading && <Skeleton className="h-48" rounded="card" />}
        {sites.isError && <LoadError query={sites} title={errorText(sites.error)} />}
        {sites.data && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('name')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </Field>
            <Field label={t('site')}>
              <Select
                aria-label={t('site')}
                value={chosen}
                onValueChange={setSite}
                options={sites.data.map((x) => ({ value: x.id, label: x.name }))}
              />
            </Field>
            <Field label={t('timeZone')}>
              <Input
                value={timeZone}
                onChange={(e) => setZone(e.target.value)}
                maxLength={60}
                spellCheck={false}
              />
            </Field>
            <Field label={t('format')}>
              <Select
                aria-label={t('format')}
                value={format}
                onValueChange={start}
                options={[
                  ...DEVICE_LOG_FORMATS.map((f) => ({ value: f.key, label: f.name })),
                  { value: CUSTOM, label: t('custom') },
                ]}
              />
            </Field>
            {strands && (
              <div className="sm:col-span-2" data-testid="strands-reads">
                <Banner tone="warning" title={t('strands')} />
              </div>
            )}
            {unverified && (
              <div className="sm:col-span-2" data-testid="format-unverified">
                <Banner tone="warning" title={t('unverified')} />
              </div>
            )}
            <div className="sm:col-span-2">
              <Field label={t('sample')} hint={t('sampleHint')}>
                <input
                  type="file"
                  accept=".dat,.txt,.csv,text/plain,text/csv"
                  aria-label={t('sample')}
                  className="text-callout"
                  data-testid="device-sample"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    const text = file ? await file.slice(0, 4000).text() : '';
                    setSample(
                      text
                        .split(/\r\n|\r|\n/)
                        .filter((l) => l.trim() !== '')
                        .slice(0, 5),
                    );
                  }}
                />
              </Field>
              {rows.length > 0 && (
                <div className="mt-2 overflow-x-auto rounded-card border border-border">
                  <table
                    className="w-full border-collapse text-caption"
                    aria-label={t('sampleTable')}
                    data-testid="sample-table"
                  >
                    <thead>
                      <tr className="bg-surface-2 text-left text-text-2">
                        {columns.map((c) => (
                          <th key={c.value} scope="col" className="px-2 py-1 whitespace-nowrap">
                            {c.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => (
                        <tr key={i} className="border-t border-border">
                          {columns.map((c) => (
                            <td key={c.value} className="px-2 py-1 whitespace-nowrap">
                              {r[Number(c.value)] ?? ''}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <Field label={t('delimiter')}>
              <Select
                aria-label={t('delimiter')}
                value={def.delimiter}
                onValueChange={(v) => change({ delimiter: v as LogFormat['delimiter'] })}
                options={LOG_DELIMITERS.map((d) => ({ value: d, label: t(`delimiters.${d}`) }))}
              />
            </Field>
            <Field label={t('skipLines')}>
              <Input
                type="number"
                min={0}
                max={20}
                value={String(def.skipLines)}
                onChange={(e) =>
                  change({ skipLines: Math.min(20, Math.max(0, Number(e.target.value) || 0)) })
                }
              />
            </Field>
            {columnSelect(t('userColumn'), def.userColumn, (v) => change({ userColumn: v ?? 0 }))}
            {columnSelect(t('dateColumn'), def.dateColumn, (v) => change({ dateColumn: v ?? 0 }))}
            {columnSelect(
              t('timeColumn'),
              def.timeColumn,
              (v) => change({ timeColumn: v }),
              t('sameAsDate'),
            )}
            <Field label={t('dateFormat')}>
              <Select
                aria-label={t('dateFormat')}
                value={def.dateFormat}
                onValueChange={(v) => change({ dateFormat: v as LogFormat['dateFormat'] })}
                options={LOG_DATE_FORMATS.map((f) => ({ value: f, label: f }))}
              />
            </Field>
            {columnSelect(
              t('directionColumn'),
              def.directionColumn,
              (v) => change({ directionColumn: v }),
              t('noColumn'),
              t('directionHint'),
            )}
            <Field label={t('directionRule')}>
              <Select
                aria-label={t('directionRule')}
                value={rule}
                onValueChange={(v) => setRule(v as (typeof RULES)[number])}
                options={RULES.map((r) => ({ value: r, label: t(`rules.${r}`) }))}
              />
            </Field>
            {def.directionColumn !== null && (
              <>
                <Field label={t('inValues')} hint={t('valuesHint')}>
                  <Input
                    value={inText}
                    onChange={(e) => {
                      setInText(e.target.value);
                      setFormat(CUSTOM);
                    }}
                  />
                </Field>
                <Field label={t('outValues')} hint={t('valuesHint')}>
                  <Input
                    value={outText}
                    onChange={(e) => {
                      setOutText(e.target.value);
                      setFormat(CUSTOM);
                    }}
                  />
                </Field>
              </>
            )}
            <Field label={t('repeatSeconds')}>
              <Input
                type="number"
                min={0}
                max={3600}
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
              />
            </Field>
            <Field label={t('otherPunchSeconds')} hint={t('otherPunchHint')}>
              <Input
                type="number"
                min={0}
                max={3600}
                value={other}
                onChange={(e) => setOther(e.target.value)}
              />
            </Field>
            <div className="self-end">
              <Checkbox
                checked={active}
                onCheckedChange={(v) => setActive(v === true)}
                label={t('active')}
              />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
