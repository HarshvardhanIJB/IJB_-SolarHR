'use client';

import { TRPCClientError } from '@trpc/client';
import {
  Banner,
  Button,
  Combobox,
  DatePicker,
  Field,
  Input,
  Select,
  Textarea,
  toast,
  type ComboboxOption,
} from '@solarhr/ui';
import {
  GOAL_UNITS,
  editableGoalValue,
  parseGoalValue,
  weightLeft,
  type GoalLevel,
  type GoalUnit,
} from '@solarhr/module-performance/client';
import { useTranslations } from 'next-intl';
import { useMemo, useState, type FormEvent } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText, type GoalView } from '../hooks';
import { mainCycle, weightUsedIn } from './goal-parts';
import { LoadError } from '../../load-error';
import { OwnerPicker, type PickedOwner } from './owner-picker';
import { useGoalAccess } from './use-goal-access';

type FieldName =
  | 'title'
  | 'description'
  | 'start'
  | 'target'
  | 'weight'
  | 'dueDate'
  | 'parent'
  | 'department'
  | 'reason';
type Errors = Partial<Record<FieldName, string>>;

/** Which field a server error belongs to (the server's code, without its prefix). */
const FIELD_OF_ERROR: Record<string, FieldName> = {
  goalTitle: 'title',
  goalDescription: 'description',
  goalDate: 'dueDate',
  goalWeight: 'weight',
  goalWeightOver: 'weight',
  goalTarget: 'target',
  goalDepartment: 'department',
  goalParent: 'parent',
  changeReason: 'reason',
  additionReason: 'reason',
};

interface EditPatch {
  title?: string;
  description?: string | null;
  startValue?: string;
  targetValue?: string;
  weight?: number;
  dueDate?: string;
}

export interface GoalFormProps {
  /** The goal being changed; leave out to make a new one. */
  goal?: GoalView | undefined;
  /** The organisation's date from the server, for the date picker. */
  today: string | null;
  /** The reason for a change to a locked goal; the parent owns it when it needs it too. */
  reason?: string | undefined;
  onReasonChange?: ((reason: string) => void) | undefined;
  onDone: (result: { applied: boolean; created: boolean }) => void;
  onCancel?: (() => void) | undefined;
}

/**
 * The goal form: new goal (in a sheet) and edit (on the goal's record). Validation words are the
 * server's own (`performance.errors.*`), shown under the field they belong to. After the cycle's
 * lock date an edit needs a reason and goes to the manager for agreement.
 */
export function GoalForm({
  goal,
  today,
  reason: reasonProp,
  onReasonChange,
  onDone,
  onCancel,
}: GoalFormProps) {
  const t = useTranslations('performanceGoals.form');
  const terr = useTranslations('performance.errors');
  const tc = useTranslations('performance.common');
  const tlevel = useTranslations('performance.common.level');
  const tunit = useTranslations('performance.common.unit');
  const errorText = useErrorText();
  const access = useGoalAccess();
  const utils = trpc.useUtils();

  const levels = useMemo(() => {
    const out: GoalLevel[] = [];
    if (access.manage) out.push('individual');
    if (access.orgManage) out.push('department', 'company');
    return out;
  }, [access.manage, access.orgManage]);
  const [chosenLevel, setChosenLevel] = useState<GoalLevel>('individual');
  const level: GoalLevel = goal
    ? goal.level
    : levels.includes(chosenLevel)
      ? chosenLevel
      : (levels[0] ?? 'individual');
  const individual = level === 'individual';

  const [title, setTitle] = useState(goal?.title ?? '');
  const [description, setDescription] = useState(goal?.description ?? '');
  const [unit, setUnit] = useState<GoalUnit>(goal?.unit ?? 'percent');
  const [startText, setStartText] = useState(
    goal ? editableGoalValue(goal.unit, goal.startValue) : '0',
  );
  const [targetText, setTargetText] = useState(
    goal ? editableGoalValue(goal.unit, goal.targetValue) : '',
  );
  const [weightText, setWeightText] = useState(goal ? String(goal.weight) : '');
  const [dueDate, setDueDate] = useState<string | null>(goal?.dueDate ?? null);
  const [parentId, setParentId] = useState<string | null>(null);
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [owner, setOwner] = useState<PickedOwner | null>(null);
  const [ownReason, setOwnReason] = useState('');
  const reason = reasonProp ?? ownReason;
  const setReason = onReasonChange ?? setOwnReason;
  // The server says when a new goal comes after the lock date and needs a reason.
  const [lateAddition, setLateAddition] = useState(false);
  // Somebody else's locked goal: the manager or HR changes it on their own word, with a reason.
  const forSomeoneElse = goal !== undefined && goal.level === 'individual' && !goal.mine;
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);

  // How much weight is left among the owner's goals (advisory: the server checks it again).
  const ownerId = goal ? (goal.mine ? null : goal.ownerPersonId) : (owner?.personId ?? null);
  const mineList = trpc.performance.goals.list.useQuery(
    { view: 'mine' },
    { retry: false, enabled: individual && ownerId === null },
  );
  const teamList = trpc.performance.goals.list.useQuery(
    { view: 'team', ...(ownerId ? { personId: ownerId } : {}) },
    { retry: false, enabled: individual && ownerId !== null },
  );
  const owned = ownerId === null ? mineList.data : teamList.data;
  const weightCycle = goal ? goal.cycleId : mainCycle(owned ?? []);
  const left = owned ? weightLeft([weightUsedIn(owned, weightCycle, goal?.id)]) : null;

  // The company and department goals this one can align to (made only when a goal is new).
  const aboveList = trpc.performance.goals.list.useQuery(
    { view: 'company' },
    { retry: false, enabled: !goal && level !== 'company' },
  );
  const parentOptions: ComboboxOption[] = (aboveList.data ?? [])
    .filter((g) => g.status === 'active' && (level === 'department' ? g.level === 'company' : true))
    .map((g) => ({
      value: g.id,
      label: g.title,
      hint:
        g.level === 'department' && g.departmentName
          ? `${tlevel('department')} · ${g.departmentName}`
          : tlevel(g.level),
    }));

  const departments = trpc.org.departments.list.useQuery(undefined, {
    retry: false,
    enabled: !goal && level === 'department',
  });
  const departmentOptions: ComboboxOption[] = (departments.data ?? []).map((d) => ({
    value: d.id,
    label: d.name,
  }));

  const serverError = (error: unknown) => {
    const code =
      error instanceof TRPCClientError
        ? String(error.message).replace(/^errors\.performance\./, '')
        : '';
    if (code === 'additionReason') setLateAddition(true);
    const field = FIELD_OF_ERROR[code];
    if (field) {
      const next: Errors = {};
      next[field] = errorText(error);
      setErrors(next);
      setFormError(null);
    } else {
      setErrors({});
      setFormError(errorText(error));
    }
  };
  const finish = (applied: boolean, created: boolean) => {
    void utils.performance.goals.list.invalidate();
    void utils.performance.goals.tree.invalidate();
    void utils.performance.goals.get.invalidate();
    onDone({ applied, created });
  };
  const create = trpc.performance.goals.create.useMutation({
    onSuccess: () => {
      toast({ title: t('created'), tone: 'positive' });
      finish(true, true);
    },
    onError: serverError,
  });
  const update = trpc.performance.goals.update.useMutation({
    onSuccess: (result) => {
      toast({ title: result.applied ? t('saved') : t('sent'), tone: 'positive' });
      finish(result.applied, false);
    },
    onError: serverError,
  });
  const pending = create.isPending || update.isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const problems: Errors = {};
    const cleanTitle = title.trim();
    if (cleanTitle.length < 3 || cleanTitle.length > 200) problems.title = terr('goalTitle');
    if (description.length > 2000) problems.description = terr('goalDescription');
    const start = parseGoalValue(unit, startText);
    const target = parseGoalValue(unit, targetText);
    if (start === null) problems.start = t('valueInvalid');
    if (target === null) problems.target = t('valueInvalid');
    if (start !== null && target !== null && start === target) problems.target = terr('goalTarget');
    const weight = /^\d{1,3}$/.test(weightText.trim()) ? Number(weightText.trim()) : NaN;
    if (!Number.isInteger(weight) || weight < 1 || weight > 100)
      problems.weight = terr('goalWeight');
    else if (individual && left !== null && weight > left) problems.weight = terr('goalWeightOver');
    if (!dueDate) problems.dueDate = terr('goalDate');
    if (!goal && level === 'department' && !departmentId)
      problems.department = terr('goalDepartment');
    if (goal?.locked && reason.trim().length < 5) problems.reason = terr('changeReason');
    if (!goal && lateAddition && reason.trim().length < 5) problems.reason = terr('additionReason');
    setErrors(problems);
    setFormError(null);
    if (Object.keys(problems).length > 0 || start === null || target === null || !dueDate) return;

    if (!goal) {
      create.mutate({
        level,
        title: cleanTitle,
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(owner && individual ? { ownerPersonId: owner.personId } : {}),
        ...(level === 'department' && departmentId ? { departmentId } : {}),
        ...(parentId && level !== 'company' ? { parentGoalId: parentId } : {}),
        unit,
        startValue: start,
        targetValue: target,
        weight,
        dueDate,
        ...(lateAddition && individual ? { reason: reason.trim() } : {}),
      });
      return;
    }

    const patch: EditPatch = {};
    if (cleanTitle !== goal.title) patch.title = cleanTitle;
    const cleanDescription = description.trim();
    if (cleanDescription !== (goal.description ?? ''))
      patch.description = cleanDescription === '' ? null : cleanDescription;
    if (start !== goal.startValue) patch.startValue = start;
    if (target !== goal.targetValue) patch.targetValue = target;
    if (weight !== goal.weight) patch.weight = weight;
    if (dueDate !== goal.dueDate) patch.dueDate = dueDate;
    if (Object.keys(patch).length === 0) {
      setFormError(t('nothingChanged'));
      return;
    }
    update.mutate({
      id: goal.id,
      patch,
      ...(goal.locked ? { reason: reason.trim() } : {}),
    });
  };

  const dateProps = {
    ...(today ? { today } : {}),
    // Not into the past: an overdue goal may keep its date, or move forward.
    ...(today ? { min: goal && goal.dueDate < today ? goal.dueDate : today } : {}),
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-5"
      data-testid="goal-form"
      aria-label={goal ? t('editLabel') : t('newLabel')}
    >
      {formError && (
        <div data-testid="goal-form-error">
          <Banner tone="negative" title={formError} />
        </div>
      )}
      {goal?.locked && (
        <div data-testid="goal-locked-note">
          <Banner tone="warning" title={t(forSomeoneElse ? 'lockedNoteOther' : 'lockedNote')} />
        </div>
      )}

      {(goal || levels.length > 1) && (
        <Field label={t('level')} hint={goal ? t('levelFixed') : undefined}>
          <div data-testid="goal-level-field">
            <Select
              disabled={goal !== undefined}
              value={level}
              onValueChange={(v) => {
                setChosenLevel(v as GoalLevel);
                setParentId(null);
                setDepartmentId(null);
              }}
              options={(goal ? [goal.level] : levels).map((l) => ({
                value: l,
                label: tlevel(l),
              }))}
            />
          </div>
        </Field>
      )}

      <Field label={t('title')} required error={errors.title}>
        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={200}
          placeholder={t('titlePlaceholder')}
          data-testid="goal-title-input"
        />
      </Field>

      <Field
        label={t('description')}
        optionalLabel={t('optional')}
        hint={t('descriptionHint')}
        error={errors.description}
      >
        <Textarea
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={3}
          maxLength={2000}
          data-testid="goal-description-input"
        />
      </Field>

      <Field label={t('unit')} hint={goal ? t('unitFixed') : t('unitHint')}>
        <div data-testid="goal-unit-field">
          <Select
            disabled={goal !== undefined}
            value={unit}
            onValueChange={(v) => setUnit(v as GoalUnit)}
            options={GOAL_UNITS.map((u) => ({ value: u, label: tunit(u) }))}
          />
        </div>
      </Field>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label={t('start')}
          required
          hint={t(`valueHint.${unit}` as never)}
          error={errors.start}
        >
          <Input
            value={startText}
            onChange={(event) => setStartText(event.target.value)}
            inputMode={unit === 'amount' ? 'decimal' : 'numeric'}
            data-testid="goal-start-input"
          />
        </Field>
        <Field
          label={t('target')}
          required
          hint={t(`valueHint.${unit}` as never)}
          error={errors.target}
        >
          <Input
            value={targetText}
            onChange={(event) => setTargetText(event.target.value)}
            inputMode={unit === 'amount' ? 'decimal' : 'numeric'}
            data-testid="goal-target-input"
          />
        </Field>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label={t('weight')}
          required
          hint={individual && left !== null ? t('weightLeft', { left }) : t('weightHint')}
          error={errors.weight}
        >
          <Input
            value={weightText}
            onChange={(event) => setWeightText(event.target.value)}
            inputMode="numeric"
            data-testid="goal-weight-input"
          />
        </Field>
        <Field label={t('dueDate')} required error={errors.dueDate}>
          <div data-testid="goal-due-input">
            <DatePicker
              value={dueDate}
              onValueChange={setDueDate}
              clearable={false}
              {...dateProps}
            />
          </div>
        </Field>
      </div>

      {!goal && level !== 'company' && aboveList.isError && (
        <LoadError query={aboveList} title={errorText(aboveList.error)} />
      )}
      {!goal && level !== 'company' && (
        <Field
          label={t('alignsTo')}
          optionalLabel={t('optional')}
          hint={t(level === 'department' ? 'alignsToCompany' : 'alignsToAbove')}
          error={errors.parent}
        >
          <div data-testid="goal-parent-input">
            <Combobox
              value={parentId}
              onValueChange={setParentId}
              options={parentOptions}
              placeholder={t('alignsNone')}
              searchPlaceholder={t('alignsSearch')}
              emptyText={t('alignsEmpty')}
            />
          </div>
        </Field>
      )}

      {!goal && level === 'department' && (
        <Field
          label={t('department')}
          required
          hint={departments.isLoadingError ? undefined : t('departmentHint')}
          error={
            errors.department ?? (departments.isLoadingError ? t('departmentsDenied') : undefined)
          }
        >
          <div data-testid="goal-department-input">
            <Combobox
              value={departmentId}
              onValueChange={setDepartmentId}
              options={departmentOptions}
              placeholder={t('departmentPlaceholder')}
              searchPlaceholder={t('departmentSearch')}
              emptyText={t('departmentEmpty')}
              disabled={departments.isLoadingError}
            />
          </div>
        </Field>
      )}

      {!goal && individual && access.wideManage && (
        <OwnerPicker
          value={owner}
          onChange={(next) => {
            setOwner(next);
            setLateAddition(false);
          }}
        />
      )}

      {(goal?.locked || (!goal && lateAddition && individual)) && (
        <Field
          label={tc('reason')}
          required
          hint={t(!goal ? 'addReasonHint' : forSomeoneElse ? 'reasonHintOther' : 'reasonHint')}
          error={errors.reason}
        >
          <Textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={2}
            maxLength={500}
            data-testid="goal-reason-input"
          />
        </Field>
      )}

      <div className="flex items-center justify-end gap-2">
        {onCancel && (
          <Button onClick={onCancel} data-testid="goal-cancel">
            {tc('cancel')}
          </Button>
        )}
        <Button type="submit" variant="primary" loading={pending} data-testid="goal-save">
          {goal ? tc('save') : t('create')}
        </Button>
      </div>
    </form>
  );
}
