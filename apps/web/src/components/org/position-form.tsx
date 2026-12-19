'use client';

import {
  Banner,
  Button,
  Combobox,
  DatePicker,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  Switch,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { useErrorText, useLookups, type PositionRow } from './hooks';

const NONE = '__none__';

interface FormState {
  title: string;
  designationId: string;
  departmentId: string;
  gradeId: string;
  legalEntityId: string;
  locationId: string;
  costCentreId: string;
  reportsToPositionId: string | null;
  isDepartmentHead: boolean;
  effectiveFrom: string;
  reason: string;
}

const blank = (today: string): FormState => ({
  title: '',
  designationId: NONE,
  departmentId: '',
  gradeId: '',
  legalEntityId: NONE,
  locationId: NONE,
  costCentreId: NONE,
  reportsToPositionId: null,
  isDepartmentHead: false,
  effectiveFrom: today,
  reason: '',
});

const fromPosition = (p: PositionRow, today: string): FormState => ({
  title: p.title,
  designationId: p.designationId ?? NONE,
  departmentId: p.departmentId,
  gradeId: p.gradeId,
  legalEntityId: p.legalEntityId ?? NONE,
  locationId: p.locationId ?? NONE,
  costCentreId: p.costCentreId ?? NONE,
  reportsToPositionId: p.reportsToPositionId,
  isDepartmentHead: p.isDepartmentHead,
  effectiveFrom: today,
  reason: '',
});

const orNull = (value: string) => (value === NONE ? null : value);

type TextKey = 'designationId' | 'legalEntityId' | 'locationId' | 'costCentreId';

/**
 * Create a position, or propose changes to one. Either way the result is a request: nothing
 * changes until a second person approves it.
 */
export function PositionFormSheet({
  open,
  onOpenChange,
  position,
  onSubmitted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit this position; omit to create. */
  position?: PositionRow | undefined;
  onSubmitted?: () => void;
}) {
  const today = useOrgToday();
  const t = useTranslations('org.form');
  const errorText = useErrorText();
  const lookups = useLookups();
  const utils = trpc.useUtils();
  const all = trpc.org.positions.list.useQuery(undefined, { enabled: open, staleTime: 15_000 });
  const [state, setState] = useState<FormState>(() => blank(today));
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (open) {
      setState(position ? fromPosition(position, today) : blank(today));
      setTouched(false);
    }
  }, [open, position, today]);

  const propose = trpc.org.positions.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), description: t('sentBody'), tone: 'positive' });
      void utils.org.invalidate();
      void utils.approvals.invalidate();
      onOpenChange(false);
      onSubmitted?.();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const managers = useMemo(
    () =>
      (all.data ?? [])
        .filter((p) => p.positionId !== position?.positionId && p.status !== 'closed')
        .map((p) => ({ value: p.positionId, label: p.title, hint: p.code })),
    [all.data, position?.positionId],
  );
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setState((s) => ({ ...s, [key]: value }));
  const requiredMissing = !state.title.trim() || !state.departmentId || !state.gradeId;

  const submit = () => {
    setTouched(true);
    if (requiredMissing) return;
    const values = {
      title: state.title.trim(),
      designationId: orNull(state.designationId),
      departmentId: state.departmentId,
      gradeId: state.gradeId,
      legalEntityId: orNull(state.legalEntityId),
      locationId: orNull(state.locationId),
      costCentreId: orNull(state.costCentreId),
      reportsToPositionId: state.reportsToPositionId,
      isDepartmentHead: state.isDepartmentHead,
    };
    const reason = state.reason.trim();
    if (!position) {
      propose.mutate({
        kind: 'create',
        effectiveFrom: state.effectiveFrom,
        ...(reason ? { reason } : {}),
        values,
      });
      return;
    }
    const moved = position.departmentId !== values.departmentId;
    const onlyLine =
      !moved &&
      position.title === values.title &&
      position.gradeId === values.gradeId &&
      (position.designationId ?? null) === values.designationId &&
      (position.legalEntityId ?? null) === values.legalEntityId &&
      (position.locationId ?? null) === values.locationId &&
      (position.costCentreId ?? null) === values.costCentreId &&
      position.isDepartmentHead === values.isDepartmentHead;
    propose.mutate({
      kind: moved ? 'move' : onlyLine ? 'reporting_line' : 'update',
      positionId: position.positionId,
      effectiveFrom: state.effectiveFrom,
      ...(reason ? { reason } : {}),
      values,
    });
  };

  const optional = (label: string, list: { id: string; name: string }[], key: TextKey) => (
    <Field label={label} optionalLabel={t('optional')}>
      <Select
        value={state[key]}
        onValueChange={(v) => set(key, v)}
        options={[
          { value: NONE, label: t('none') },
          ...list.map((o) => ({ value: o.id, label: o.name })),
        ]}
      />
    </Field>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={position ? t('editTitle') : t('createTitle')}
        description={t('approvalNote')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="position-form"
              loading={propose.isPending}
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <form
          id="position-form"
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          noValidate
        >
          <Field
            label={t('title')}
            required
            {...(touched && !state.title.trim() ? { error: t('required') } : {})}
          >
            <Input
              value={state.title}
              maxLength={160}
              onChange={(e) => set('title', e.target.value)}
            />
          </Field>
          <Field
            label={t('department')}
            required
            {...(touched && !state.departmentId ? { error: t('required') } : {})}
          >
            <Combobox
              value={state.departmentId || null}
              onValueChange={(v) => set('departmentId', v ?? '')}
              options={lookups.departments.map((d) => ({
                value: d.id,
                label: d.name,
                hint: d.code,
              }))}
              placeholder={t('choose')}
              searchPlaceholder={t('search')}
              emptyText={t('noMatches')}
            />
          </Field>
          <Field
            label={t('grade')}
            required
            {...(touched && !state.gradeId ? { error: t('required') } : {})}
          >
            <Select
              value={state.gradeId}
              onValueChange={(v) => set('gradeId', v)}
              placeholder={t('choose')}
              options={lookups.grades
                .filter((g) => g.active)
                .map((g) => ({ value: g.id, label: g.label }))}
            />
          </Field>
          {optional(
            t('designation'),
            lookups.designations.filter((d) => d.active),
            'designationId',
          )}
          <Field label={t('reportsTo')} optionalLabel={t('optional')}>
            <Combobox
              value={state.reportsToPositionId}
              onValueChange={(v) => set('reportsToPositionId', v)}
              options={managers}
              placeholder={t('none')}
              searchPlaceholder={t('search')}
              emptyText={t('noMatches')}
            />
          </Field>
          {optional(
            t('entity'),
            lookups.entities.map((e) => ({ id: e.id, name: `${e.code} · ${e.legalName}` })),
            'legalEntityId',
          )}
          {optional(t('location'), lookups.locations, 'locationId')}
          {optional(
            t('costCentre'),
            lookups.costCentres
              .filter((c) => c.active)
              .map((c) => ({ id: c.id, name: `${c.code} · ${c.name}` })),
            'costCentreId',
          )}
          <Switch
            label={t('head')}
            description={t('headHint')}
            checked={state.isDepartmentHead}
            onCheckedChange={(v) => set('isDepartmentHead', v)}
          />
          <Field label={t('effectiveFrom')} hint={t('effectiveHint')}>
            <DatePicker
              clearable={false}
              value={state.effectiveFrom}
              onValueChange={(v) => set('effectiveFrom', v ?? today)}
            />
          </Field>
          <Field label={t('reason')} optionalLabel={t('optional')}>
            <Textarea
              rows={3}
              value={state.reason}
              maxLength={500}
              onChange={(e) => set('reason', e.target.value)}
            />
          </Field>
          {propose.isError && <Banner tone="negative" title={errorText(propose.error)} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
