'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Field,
  Input,
  SegmentedControl,
  Select,
  Textarea,
  cn,
  toast,
} from '@solarhr/ui';
import { Lock, Plus, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LoadError } from '../load-error';
import { useFlow } from './flow';
import { errorCode, itemTone, useOnboardingError, useT, type ItemStatus } from './hooks';

/*
 * The pieces every section is made of: a card with the status, the note HR left, what is missing and
 * the two buttons (save for later, save and continue), plus the small inputs. Inputs are tall enough
 * for a thumb and never wider than the screen; text always comes from translation keys.
 */

export const BOX = 'h-12 text-body';

export function TextField({
  label,
  value,
  onChange,
  hint,
  type = 'text',
  optional,
  inputMode,
  max,
  min,
  today,
  openOn,
  error,
  autoComplete,
  testId,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string | undefined;
  type?: 'text' | 'tel' | 'email' | 'date' | 'number';
  optional?: boolean | undefined;
  inputMode?: 'numeric' | 'text' | 'tel' | 'email' | 'decimal' | undefined;
  max?: string | undefined;
  min?: string | undefined;
  /** The organisation's today; the date picker opens on it (type "date" only). */
  today?: string | undefined;
  /** Where the date picker opens while nothing is chosen (a date of birth: decades back). */
  openOn?: string | undefined;
  error?: string | undefined;
  autoComplete?: string | undefined;
  testId?: string | undefined;
}) {
  const t = useT('common');
  if (type === 'date') {
    return (
      <Field
        label={label}
        hint={hint}
        error={error}
        {...(optional ? { optionalLabel: t('optional') } : {})}
      >
        <div data-testid={testId}>
          <DatePicker
            value={value || null}
            onValueChange={(d) => onChange(d ?? '')}
            {...(min ? { min } : {})}
            {...(max ? { max } : {})}
            {...(today ? { today } : {})}
            {...(openOn ? { openOn } : {})}
            className={BOX}
          />
        </div>
      </Field>
    );
  }
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      {...(optional ? { optionalLabel: t('optional') } : {})}
    >
      <Input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        boxClassName={BOX}
        inputMode={inputMode}
        max={max}
        min={min}
        autoComplete={autoComplete ?? 'off'}
        data-testid={testId}
      />
    </Field>
  );
}

export function NoteField({
  label,
  value,
  onChange,
  hint,
  optional,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string | undefined;
  optional?: boolean | undefined;
}) {
  const t = useT('common');
  return (
    <Field label={label} hint={hint} {...(optional ? { optionalLabel: t('optional') } : {})}>
      <Textarea rows={3} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

export function SelectField({
  label,
  value,
  onChange,
  options,
  placeholder,
  hint,
  optional,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string | undefined;
  hint?: string | undefined;
  optional?: boolean | undefined;
}) {
  const t = useT('common');
  return (
    <Field label={label} hint={hint} {...(optional ? { optionalLabel: t('optional') } : {})}>
      <Select
        options={options}
        value={value}
        onValueChange={onChange}
        placeholder={placeholder ?? t('choose')}
        className="h-12"
      />
    </Field>
  );
}

export function YesNoField({
  label,
  value,
  onChange,
  hint,
  testId,
}: {
  label: string;
  value: boolean | null;
  onChange: (v: boolean) => void;
  hint?: string | undefined;
  testId?: string | undefined;
}) {
  const t = useT('common');
  return (
    <Field label={label} hint={hint}>
      <div data-testid={testId}>
        <SegmentedControl
          aria-label={label}
          value={value === null ? ('' as 'yes') : value ? 'yes' : 'no'}
          onValueChange={(v) => onChange(v === 'yes')}
          options={[
            { value: 'yes', label: t('yes') },
            { value: 'no', label: t('no') },
          ]}
          fullWidth
        />
      </div>
    </Field>
  );
}

/**
 * A key for each row of an editable list whose rows carry no id of their own, so that removing one
 * does not hand its focus and state to the next. `drop` and `put` go with a removal and its undo.
 */
export function useRowKeys(length: number) {
  // `next` only goes up, so a removed row's key stays its own until Undo brings it back.
  const [state, setState] = useState(() => ({
    keys: Array.from({ length }, (_, i) => i),
    next: length,
  }));
  if (state.keys.length !== length) {
    const { keys, next } = state;
    setState({
      keys: Array.from({ length }, (_, i) => keys[i] ?? next + i - keys.length),
      next: next + Math.max(0, length - keys.length),
    });
  }
  return {
    keys: state.keys,
    drop: (index: number) =>
      setState((now) => ({ ...now, keys: now.keys.filter((_, i) => i !== index) })),
    put: (index: number, key: number) =>
      setState((now) => ({ ...now, keys: now.keys.toSpliced(index, 0, key) })),
  };
}

/** A list the person adds rows to and removes rows from, one card per row. */
export function Repeater<T>({
  rows,
  setRows,
  blank,
  max,
  addLabel,
  rowLabel,
  renderRow,
  minRows = 0,
  testId,
}: {
  rows: T[];
  setRows: (rows: T[]) => void;
  blank: () => T;
  max: number;
  addLabel: string;
  rowLabel: (index: number) => string;
  renderRow: (row: T, set: (patch: Partial<T>) => void, index: number) => ReactNode;
  minRows?: number;
  testId?: string | undefined;
}) {
  const t = useT('common');
  const own = useFlow().mode === 'candidate';
  const { keys, drop, put } = useRowKeys(rows.length);
  // The undo button outlives this render: it puts the row back into the list as it is by then.
  const latest = useRef({ rows, setRows, put });
  useEffect(() => {
    latest.current = { rows, setRows, put };
  });
  const remove = (index: number) => {
    const row = rows[index]!;
    const key = keys[index]!;
    drop(index);
    setRows(rows.filter((_, i) => i !== index));
    toast({
      title: t('removed', { row: rowLabel(index + 1) }),
      action: {
        label: t('undo'),
        onClick: () => {
          const now = latest.current;
          if (now.rows.length >= max) return;
          now.put(index, key);
          now.setRows(now.rows.toSpliced(index, 0, row));
        },
      },
    });
  };
  return (
    <div className="flex flex-col gap-4" data-testid={testId}>
      {rows.map((row, index) => (
        <Card
          key={keys[index] ?? index}
          padding="md"
          className={cn('flex flex-col', own ? 'gap-5' : 'gap-4 bg-surface-2')}
        >
          <div className="flex items-center justify-between gap-2">
            <p className={own ? 'text-headline' : 'text-callout font-medium'}>
              {rowLabel(index + 1)}
            </p>
            {rows.length > minRows && (
              <Button
                variant="ghost"
                size="sm"
                leading={<Trash2 aria-hidden="true" />}
                onClick={() => remove(index)}
              >
                {t('remove')}
              </Button>
            )}
          </div>
          {renderRow(
            row,
            (patch) => setRows(rows.map((r, i) => (i === index ? { ...r, ...patch } : r))),
            index,
          )}
        </Card>
      ))}
      {rows.length < max && (
        <Button
          variant="secondary"
          leading={<Plus aria-hidden="true" />}
          onClick={() => setRows([...rows, blank()])}
          className="self-start"
        >
          {addLabel}
        </Button>
      )}
    </div>
  );
}

export function ConsentRow({
  checked,
  onChange,
  label,
  disabled,
  testId,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  testId?: string | undefined;
}) {
  return (
    <div data-testid={testId}>
      <Checkbox
        checked={checked}
        onCheckedChange={(v) => onChange(v === true)}
        label={label}
        disabled={disabled ?? false}
      />
    </div>
  );
}

/** For the joiner only what HR sent back or what is still promised stands out; the rest is quiet. */
const ownTone = {
  not_started: 'neutral',
  in_progress: 'neutral',
  submitted: 'neutral',
  accepted: 'positive',
  rejected: 'warning',
  to_follow: 'warning',
} as const;

/** `own`: read by the joiner themself, for whom an item waiting for HR's check needs nothing. */
export function StatusBadge({ status, own = false }: { status: ItemStatus; own?: boolean }) {
  const t = useT('status');
  if (!own) return <Badge tone={itemTone[status]}>{t(status)}</Badge>;
  return (
    <Badge
      tone={ownTone[status]}
      {...(status === 'submitted' ? { icon: <Send aria-hidden="true" /> } : {})}
    >
      {t(status)}
    </Badge>
  );
}

/**
 * The frame of one section: a card at HR's desk, and for the joiner a plain part of the step, so that
 * the rows and boxes inside it are never a card in a card. It shows the status and anything HR said,
 * locks the fields once the item is accepted, lists what is missing, and runs "save" and "save and
 * continue" through the flow: the first writes what was typed, the second also sends the item for
 * checking.
 */
export function SectionCard({
  itemKey,
  title,
  description,
  children,
  onSave,
  onDone,
  sendLabel,
  extraActions,
  hideActions,
  always,
}: {
  itemKey: string;
  title: string;
  description?: string | undefined;
  children: ReactNode;
  /** Writes what was typed; throws to stop. */
  onSave: () => Promise<void>;
  onDone?: (() => void) | undefined;
  sendLabel?: string | undefined;
  extraActions?: ReactNode;
  hideActions?: boolean;
  /** Shown even when the item is locked (text to read again, not fields to edit). */
  always?: ReactNode;
}) {
  const t = useT('common');
  const tp = useT('problems');
  const flow = useFlow();
  const errorText = useOnboardingError();
  const query = flow.useSection(itemKey);
  const [busy, setBusy] = useState<'save' | 'send' | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const view = query.data;
  const status = (view?.status ?? 'not_started') as ItemStatus;
  const locked = status === 'accepted';
  const own = flow.mode === 'candidate';
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });

  const run = async (mode: 'save' | 'send') => {
    setBusy(mode);
    setProblems([]);
    try {
      await onSave();
      if (mode === 'send') {
        try {
          await flow.submit(itemKey);
          toast({ title: t('sent'), tone: 'positive' });
          onDone?.();
        } catch (error) {
          if (errorCode(error) === 'errors.onboarding.incomplete') {
            const fresh = await query.refetch();
            setProblems(fresh.data?.problems ?? []);
          } else throw error;
        }
      } else {
        toast({ title: t('saved') });
      }
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };

  const shown = problems.length > 0 ? problems : [];
  return (
    <Card
      as="section"
      padding={own ? 'none' : 'md'}
      className={cn(
        'flex flex-col',
        own ? 'gap-6 rounded-none border-0 border-t bg-transparent pt-8' : 'gap-5',
      )}
      data-testid={`section-${itemKey}`}
      data-status={status}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className={own ? 'text-title-2' : 'text-headline'}>{title}</h2>
          {description && (
            <p className={cn('mt-1 text-text-2', own ? 'text-body' : 'text-callout')}>
              {description}
            </p>
          )}
        </div>
        <StatusBadge status={status} own={own} />
      </div>
      {view?.returnReason && status === 'rejected' && (
        <Banner tone="warning" title={t('returnedTitle')}>
          <span data-testid="return-reason">{view.returnReason}</span>
        </Banner>
      )}
      {view?.enteredVia === 'hr' && (
        <Banner tone="info" title={t('enteredByHrTitle')}>
          {t('enteredByHrBody')}
        </Banner>
      )}
      {/* What was saved did not load, or a later refresh failed: say so, with a retry. With nothing
          loaded the form below is disabled rather than shown empty. */}
      {query.isError && <LoadError query={query} />}
      {locked && own ? (
        <p className="flex items-start gap-2 text-body text-text-2">
          <Lock aria-hidden="true" className="mt-[4px] size-[16px] shrink-0" />
          {t('acceptedBody')}
        </p>
      ) : locked ? (
        <Banner tone="positive" title={t('acceptedTitle')}>
          {t('acceptedBody')}
        </Banner>
      ) : null}
      <fieldset
        disabled={locked || query.isLoading || (query.isError && !view)}
        className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0"
      >
        {children}
      </fieldset>
      {always}
      {shown.length > 0 && (
        <Banner tone="negative" title={t('missingTitle')}>
          <ul className="list-disc pl-5" data-testid="problems">
            {shown.map((p) => (
              <li key={p}>{tp.has(p) ? tp(p) : tp('generic')}</li>
            ))}
          </ul>
        </Banner>
      )}
      {!locked && !hideActions && (
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          {extraActions}
          <Button
            variant="secondary"
            loading={busy === 'save'}
            disabled={busy !== null}
            onClick={() => void run('save')}
            data-testid={`save-${itemKey}`}
          >
            {t('saveForLater')}
          </Button>
          <Button
            variant="primary"
            loading={busy === 'send'}
            disabled={busy !== null}
            onClick={() => void run('send')}
            data-testid={`send-${itemKey}`}
          >
            {sendLabel ??
              (flow.mode === 'hr' ? t('saveAndSendForCandidate') : t('saveAndContinue'))}
          </Button>
        </div>
      )}
    </Card>
  );
}
