'use client';

import { Button, Checkbox, Field, Input, Select, Switch, Textarea } from '@solarhr/ui';
import type { TypeRules } from '@solarhr/module-leave/client';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';

/*
 * The rules of one leave type, beyond the policy pack's figures. Everything left empty or off does
 * nothing. The values are part of the type's effective-dated version.
 */

/** A number typed freely; `undefined` while it is empty or not yet a number. */
function NumberField({
  label,
  hint,
  value,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  value: number | null | undefined;
  onChange: (value: number | undefined) => void;
  disabled: boolean;
}) {
  const [text, setText] = useState(value === null || value === undefined ? '' : String(value));
  return (
    <Field label={label} hint={hint}>
      <Input
        inputMode="decimal"
        value={text}
        disabled={disabled}
        onChange={(e) => {
          const next = e.target.value.replace(/[^\d.]/g, '');
          setText(next);
          const parsed = Number(next);
          onChange(next === '' || Number.isNaN(parsed) ? undefined : parsed);
        }}
      />
    </Field>
  );
}

/** One line per entry. */
function LinesField({
  label,
  hint,
  value,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  value: readonly string[] | undefined;
  onChange: (value: string[] | undefined) => void;
  disabled: boolean;
}) {
  const [text, setText] = useState((value ?? []).join('\n'));
  return (
    <Field label={label} hint={hint}>
      <Textarea
        rows={3}
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          const lines = e.target.value
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          onChange(lines.length > 0 ? lines : undefined);
        }}
      />
    </Field>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4 border-t border-border pt-4">
      <legend className="pr-2 text-headline">{title}</legend>
      {children}
    </fieldset>
  );
}

export function TypeRulesForm({
  value,
  onChange,
  category,
  otherTypes,
  disabled,
}: {
  value: TypeRules;
  onChange: (value: TypeRules) => void;
  category: string;
  /** The other leave types, for what may not touch this one or must be used first. */
  otherTypes: { code: string; name: string }[];
  disabled: boolean;
}) {
  const t = useTranslations('leave.rules');
  const components = trpc.leave.types.payComponents.useQuery(undefined, {
    enabled: !disabled,
    retry: false,
  });
  const pays =
    !!value.encashment || (value.yearEnd?.mode === 'carry' && value.yearEnd.excess === 'encash');
  const set = <K extends keyof TypeRules>(key: K, next: TypeRules[K] | undefined) => {
    const copy: TypeRules = { ...value };
    if (next === undefined || next === false) delete copy[key];
    else copy[key] = next;
    onChange(copy);
  };
  const toggle = (key: 'notWith' | 'afterExhausted', code: string, on: boolean) => {
    const have = value[key] ?? [];
    const next = on ? [...have, code] : have.filter((c) => c !== code);
    set(key, next.length > 0 ? next : undefined);
  };
  const tiers = value.notice ?? [];
  const bands = value.compOff?.bands ?? [];
  const yearEnd = value.yearEnd?.mode ?? 'none';
  const flag = (
    key:
      | 'stretchAcrossRequests'
      | 'sandwich'
      | 'twoApprovals'
      | 'certificateAcrossRequests'
      | 'confirmedOnly',
  ) => (
    <Switch
      label={t(`${key}.label`)}
      description={t(`${key}.hint`)}
      checked={value[key] ?? false}
      disabled={disabled}
      onCheckedChange={(on) => set(key, on)}
    />
  );

  return (
    <div className="flex flex-col gap-5" data-testid="type-rules">
      <div>
        <h3 className="text-headline">{t('title')}</h3>
        <p className="text-callout text-text-2">{t('subtitle')}</p>
      </div>

      <Group title={t('notice.title')}>
        {tiers.map((tier, index) => (
          <div key={index} className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <NumberField
              label={t('notice.moreThan')}
              value={tier.moreThanDays}
              disabled={disabled}
              onChange={(n) =>
                set(
                  'notice',
                  tiers.map((x, i) => (i === index ? { ...x, moreThanDays: n ?? 0 } : x)),
                )
              }
            />
            <NumberField
              label={t('notice.amount')}
              value={tier.amount}
              disabled={disabled}
              onChange={(n) =>
                set(
                  'notice',
                  tiers.map((x, i) => (i === index ? { ...x, amount: Math.trunc(n ?? 0) } : x)),
                )
              }
            />
            <Field label={t('notice.unit')}>
              <Select
                aria-label={t('notice.unit')}
                value={tier.unit}
                disabled={disabled}
                onValueChange={(unit) =>
                  set(
                    'notice',
                    tiers.map((x, i) =>
                      i === index ? { ...x, unit: unit as 'days' | 'working_days' | 'hours' } : x,
                    ),
                  )
                }
                options={(['days', 'working_days', 'hours'] as const).map((u) => ({
                  value: u,
                  label: t(`notice.units.${u}`),
                }))}
              />
            </Field>
            {!disabled && (
              <Button
                className="self-end"
                leading={<Trash2 />}
                onClick={() => {
                  const next = tiers.filter((_, i) => i !== index);
                  set('notice', next.length > 0 ? next : undefined);
                }}
              >
                {t('notice.remove')}
              </Button>
            )}
          </div>
        ))}
        {!disabled && tiers.length < 5 && (
          <Button
            className="self-start"
            leading={<Plus />}
            onClick={() => set('notice', [...tiers, { moreThanDays: 0, amount: 1, unit: 'days' }])}
          >
            {t('notice.add')}
          </Button>
        )}
        <Switch
          label={t('emergency.label')}
          description={t('emergency.hint')}
          checked={!!value.emergency}
          disabled={disabled}
          onCheckedChange={(on) => set('emergency', on ? { toldWithinHours: 2 } : undefined)}
        />
        {value.emergency && (
          <NumberField
            label={t('emergency.hours')}
            value={value.emergency.toldWithinHours}
            disabled={disabled}
            onChange={(n) => set('emergency', { toldWithinHours: n ?? 0 })}
          />
        )}
      </Group>

      <Group title={t('limits.title')}>
        {flag('stretchAcrossRequests')}
        {flag('sandwich')}
        {(['notWith', 'afterExhausted'] as const).map((key) => (
          <fieldset key={key} className="flex flex-col gap-2">
            <legend className="mb-1 text-callout font-medium">{t(`${key}.label`)}</legend>
            <p className="text-callout text-text-2">{t(`${key}.hint`)}</p>
            {otherTypes.map((other) => (
              <Checkbox
                key={other.code}
                label={other.name}
                checked={value[key]?.includes(other.code) ?? false}
                disabled={disabled}
                onCheckedChange={(on) => toggle(key, other.code, on === true)}
              />
            ))}
          </fieldset>
        ))}
        {flag('twoApprovals')}
      </Group>

      <Group title={t('documents.title')}>
        <NumberField
          label={t('documents.medical')}
          hint={t('documents.medicalHint')}
          value={value.medicalWithinDays}
          disabled={disabled}
          onChange={(n) => set('medicalWithinDays', n === undefined ? undefined : Math.trunc(n))}
        />
        <NumberField
          label={t('documents.fitness')}
          hint={t('documents.fitnessHint')}
          value={value.fitnessWithinDays}
          disabled={disabled}
          onChange={(n) => set('fitnessWithinDays', n === undefined ? undefined : Math.trunc(n))}
        />
        {flag('certificateAcrossRequests')}
      </Group>

      <Group title={t('who.title')}>
        {flag('confirmedOnly')}
        <NumberField
          label={t('who.maxOccasions')}
          hint={t('who.maxOccasionsHint')}
          value={value.maxOccasions}
          disabled={disabled}
          onChange={(n) => set('maxOccasions', n ? Math.trunc(n) : undefined)}
        />
        <NumberField
          label={t('who.daysPerOccasion')}
          value={value.daysPerOccasion}
          disabled={disabled}
          onChange={(n) => set('daysPerOccasion', n)}
        />
        <NumberField
          label={t('who.eventWithinDays')}
          hint={t('who.eventWithinHint')}
          value={value.eventWithinDays}
          disabled={disabled}
          onChange={(n) => set('eventWithinDays', n === undefined ? undefined : Math.trunc(n))}
        />
        <LinesField
          label={t('who.relations')}
          hint={t('who.relationsHint')}
          value={value.relations}
          disabled={disabled}
          onChange={(v) => set('relations', v)}
        />
        <Field label={t('who.unit')} hint={t('who.unitHint')}>
          <Select
            aria-label={t('who.unit')}
            value={value.dayUnit ?? 'policy'}
            disabled={disabled}
            onValueChange={(v) =>
              set('dayUnit', v === 'policy' ? undefined : (v as 'working' | 'calendar'))
            }
            options={(['policy', 'working', 'calendar'] as const).map((u) => ({
              value: u,
              label: t(`who.units.${u}`),
            }))}
          />
        </Field>
        {category === 'maternity' && (
          <Switch
            label={t('who.statutory')}
            description={t('who.statutoryHint')}
            checked={value.statutory === 'maternity'}
            disabled={disabled}
            onCheckedChange={(on) => set('statutory', on ? 'maternity' : undefined)}
          />
        )}
      </Group>

      {category !== 'comp_off' && category !== 'rotation' && (
        <Group title={t('yearEnd.title')}>
          <Field label={t('yearEnd.mode')}>
            <Select
              aria-label={t('yearEnd.mode')}
              value={yearEnd}
              disabled={disabled}
              onValueChange={(mode) =>
                set(
                  'yearEnd',
                  mode === 'none'
                    ? undefined
                    : mode === 'lapse'
                      ? { mode: 'lapse' }
                      : { mode: 'carry', capDays: null, excess: 'lapse' },
                )
              }
              options={(['none', 'lapse', 'carry'] as const).map((m) => ({
                value: m,
                label: t(`yearEnd.modes.${m}`),
              }))}
            />
          </Field>
          {value.yearEnd?.mode === 'carry' && (
            <>
              <NumberField
                label={t('yearEnd.cap')}
                hint={t('yearEnd.capHint')}
                value={value.yearEnd.capDays}
                disabled={disabled}
                onChange={(n) =>
                  set('yearEnd', {
                    mode: 'carry',
                    capDays: n ?? null,
                    excess: value.yearEnd?.mode === 'carry' ? value.yearEnd.excess : 'lapse',
                  })
                }
              />
              {category !== 'comp_off' && (
                <Field label={t('yearEnd.excess')}>
                  <Select
                    aria-label={t('yearEnd.excess')}
                    value={value.yearEnd.excess}
                    disabled={disabled}
                    onValueChange={(excess) =>
                      set('yearEnd', {
                        mode: 'carry',
                        capDays: value.yearEnd?.mode === 'carry' ? value.yearEnd.capDays : null,
                        excess: excess as 'lapse' | 'encash',
                      })
                    }
                    options={(['lapse', 'encash'] as const).map((x) => ({
                      value: x,
                      label: t(`yearEnd.excesses.${x}`),
                    }))}
                  />
                </Field>
              )}
            </>
          )}
        </Group>
      )}

      {category !== 'comp_off' && (
        <Group title={t('encash.title')}>
          <Switch
            label={t('encash.onRequest')}
            description={t('encash.hint')}
            checked={value.encashment?.onRequest ?? false}
            disabled={disabled}
            onCheckedChange={(on) =>
              set(
                'encashment',
                on ? { onRequest: true, maxDaysPerYear: 0, keepDays: 0 } : undefined,
              )
            }
          />
          {value.encashment && (
            <>
              <NumberField
                label={t('encash.max')}
                value={value.encashment.maxDaysPerYear}
                disabled={disabled}
                onChange={(n) =>
                  set('encashment', { ...value.encashment!, maxDaysPerYear: n ?? 0 })
                }
              />
              <NumberField
                label={t('encash.keep')}
                value={value.encashment.keepDays}
                disabled={disabled}
                onChange={(n) => set('encashment', { ...value.encashment!, keepDays: n ?? 0 })}
              />
            </>
          )}
        </Group>
      )}

      {pays && category !== 'comp_off' && (
        <Field label={t('encash.component')} hint={t('encash.componentHint')}>
          <Select
            aria-label={t('encash.component')}
            value={value.payComponent ?? ''}
            disabled={disabled}
            placeholder={value.payComponent ?? t('encash.pickComponent')}
            onValueChange={(v) => set('payComponent', v || undefined)}
            options={(components.data ?? []).map((c) => ({ value: c.key, label: c.label }))}
          />
        </Field>
      )}

      <Group title={t('accrual.title')}>
        <NumberField
          label={t('accrual.perDays')}
          hint={t('accrual.perDaysHint')}
          value={value.daysWorked?.perDays}
          disabled={disabled}
          onChange={(n) => set('daysWorked', n ? { perDays: Math.trunc(n) } : undefined)}
        />
        <NumberField
          label={t('accrual.pauseDays')}
          hint={t('accrual.pauseHint')}
          value={value.pause?.lwpDays}
          disabled={disabled}
          onChange={(n) =>
            set(
              'pause',
              n === undefined
                ? undefined
                : { lwpDays: Math.trunc(n), counting: value.pause?.counting ?? 'stretch' },
            )
          }
        />
        {value.pause && (
          <Field label={t('accrual.counting')}>
            <Select
              aria-label={t('accrual.counting')}
              value={value.pause.counting}
              disabled={disabled}
              onValueChange={(c) =>
                set('pause', {
                  lwpDays: value.pause!.lwpDays,
                  counting: c as 'stretch' | 'leave_year',
                })
              }
              options={(['stretch', 'leave_year'] as const).map((c) => ({
                value: c,
                label: t(`accrual.countings.${c}`),
              }))}
            />
          </Field>
        )}
      </Group>

      {category === 'comp_off' && (
        <Group title={t('compOff.title')}>
          <p className="text-callout text-text-2">{t('compOff.hint')}</p>
          {bands.map((band, index) => {
            const save = (next: (typeof bands)[number]) =>
              set('compOff', {
                validFrom: value.compOff?.validFrom ?? 'approval',
                bands: bands.map((x, i) => (i === index ? next : x)),
              });
            return (
              <div key={index} className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
                <NumberField
                  label={t('compOff.from')}
                  value={band.fromHours}
                  disabled={disabled}
                  onChange={(n) => save({ ...band, fromHours: n ?? 0 })}
                />
                <NumberField
                  label={t('compOff.to')}
                  value={band.toHours}
                  disabled={disabled}
                  onChange={(n) => save({ ...band, toHours: n ?? null })}
                />
                <Field label={t('compOff.earns')}>
                  <Select
                    aria-label={t('compOff.earns')}
                    value={String(band.day)}
                    disabled={disabled}
                    onValueChange={(d) => save({ ...band, day: d === '1' ? 1 : 0.5 })}
                    options={[
                      { value: '1', label: t('compOff.fullDay') },
                      { value: '0.5', label: t('compOff.halfDay') },
                    ]}
                  />
                </Field>
                {!disabled && (
                  <Button
                    className="self-end"
                    leading={<Trash2 />}
                    onClick={() => {
                      const next = bands.filter((_, i) => i !== index);
                      set(
                        'compOff',
                        next.length > 0
                          ? { validFrom: value.compOff?.validFrom ?? 'approval', bands: next }
                          : undefined,
                      );
                    }}
                  >
                    {t('compOff.remove')}
                  </Button>
                )}
              </div>
            );
          })}
          {!disabled && bands.length < 6 && (
            <Button
              className="self-start"
              leading={<Plus />}
              onClick={() =>
                set('compOff', {
                  validFrom: value.compOff?.validFrom ?? 'approval',
                  bands: [...bands, { fromHours: 8, toHours: null, day: 1 }],
                })
              }
            >
              {t('compOff.add')}
            </Button>
          )}
          {value.compOff && (
            <Field label={t('compOff.validFrom')}>
              <Select
                aria-label={t('compOff.validFrom')}
                value={value.compOff.validFrom}
                disabled={disabled}
                onValueChange={(v) =>
                  set('compOff', { bands, validFrom: v as 'work_date' | 'approval' })
                }
                options={(['work_date', 'approval'] as const).map((v) => ({
                  value: v,
                  label: t(`compOff.validFroms.${v}`),
                }))}
              />
            </Field>
          )}
        </Group>
      )}

      {category === 'rotation' && (
        <Group title={t('rotation.title')}>
          <p className="text-callout text-text-2">{t('rotation.hint')}</p>
          {(['distanceKm', 'daysAtSite', 'leaveDays'] as const).map((key) => (
            <NumberField
              key={key}
              label={t(`rotation.${key}`)}
              value={value.rotation?.[key]}
              disabled={disabled}
              onChange={(n) => {
                set('rotation', {
                  distanceKm: 0,
                  daysAtSite: 1,
                  leaveDays: 0,
                  count: 'calendar',
                  ...value.rotation,
                  [key]: n ?? 0,
                });
              }}
            />
          ))}
          <Field label={t('rotation.count')}>
            <Select
              aria-label={t('rotation.count')}
              value={value.rotation?.count ?? 'calendar'}
              disabled={disabled}
              onValueChange={(c) =>
                set('rotation', {
                  distanceKm: 0,
                  daysAtSite: 1,
                  leaveDays: 0,
                  ...value.rotation,
                  count: c as 'calendar' | 'attended',
                })
              }
              options={(['calendar', 'attended'] as const).map((c) => ({
                value: c,
                label: t(`rotation.counts.${c}`),
              }))}
            />
          </Field>
        </Group>
      )}
    </div>
  );
}
