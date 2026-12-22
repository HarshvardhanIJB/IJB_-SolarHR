'use client';

import type { CycleStatus } from '@solarhr/module-performance/client';
import {
  Badge,
  Banner,
  Button,
  DatePicker,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  SearchField,
  Textarea,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { trpc } from '../../../trpc/client';
import { STATUS_TONE, type Colleague } from './model';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';

/** The status of a cycle as a badge (the words are shared with the other review screens). */
export function CycleStatusBadge({ status }: { status: CycleStatus }) {
  const t = useTranslations('performance.common.status');
  return (
    <span data-testid="cycle-status" data-status={status}>
      <Badge tone={STATUS_TONE[status]}>{t(status)}</Badge>
    </span>
  );
}

/** A labelled date field. A date is `YYYY-MM-DD` text; '' means not chosen. */
export function DateField({
  label,
  hint,
  value,
  onChange,
  today,
  min,
  disabled,
  testId,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  today: string | null;
  min?: string;
  disabled?: boolean;
  testId: string;
}) {
  const t = useTranslations('performanceCycles.basics');
  return (
    <div data-testid={testId} className="min-w-0">
      <Field label={label} {...(hint ? { hint } : {})} {...(disabled ? { disabled } : {})}>
        <DatePicker
          value={value || null}
          onValueChange={(day) => onChange(day ?? '')}
          placeholder={t('pickDate')}
          clearable={false}
          {...(today ? { today } : {})}
          {...(min ? { min } : {})}
          {...(disabled ? { disabled } : {})}
        />
      </Field>
    </div>
  );
}

/**
 * Picks one colleague by name (a new manager). The search runs on the server: it lists people with
 * a login only, never yourself, and gives a name and a title.
 */
export function PersonPicker({
  label,
  selected,
  onSelect,
  testId,
}: {
  label: string;
  selected: Colleague | null;
  onSelect: (person: Colleague | null) => void;
  testId: string;
}) {
  const t = useTranslations('performanceCycles.picker');
  const errorText = useErrorText();
  const [q, setQ] = useState('');
  const term = q.trim();
  const found = trpc.performance.colleagues.search.useQuery(
    { q: term, limit: 8 },
    { enabled: term.length >= 2 && selected === null, retry: false },
  );
  if (selected) {
    return (
      <div data-testid={testId} className="flex flex-col gap-1.5">
        <span className="text-callout font-medium">{label}</span>
        <div className="flex items-center justify-between gap-3 rounded-control border border-border bg-surface-2 px-3 py-2">
          <span className="min-w-0">
            <span className="block truncate text-body" data-testid={`${testId}-chosen`}>
              {selected.name}
            </span>
            {selected.title && (
              <span className="block truncate text-callout text-text-2">{selected.title}</span>
            )}
          </span>
          <Button size="sm" onClick={() => onSelect(null)}>
            {t('change')}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div data-testid={testId} className="flex flex-col gap-2">
      <Field label={label} hint={t('hint')}>
        <SearchField
          value={q}
          onValueChange={setQ}
          placeholder={t('search')}
          data-testid={`${testId}-search`}
        />
      </Field>
      {found.isError && <LoadError query={found} title={errorText(found.error)} />}
      {term.length >= 2 && found.isSuccess && found.data.length === 0 && (
        <p className="text-callout text-text-2">{t('none')}</p>
      )}
      {found.data && found.data.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label={label}>
          {found.data.map((person) => (
            <li key={person.personId}>
              <button
                type="button"
                data-testid={`${testId}-option`}
                onClick={() => onSelect(person)}
                className="flex min-h-10 w-full flex-col items-start justify-center rounded-control border border-border px-3 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <span className="text-body">{person.name}</span>
                {person.title && <span className="text-callout text-text-2">{person.title}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A dialog that asks for a reason of at least 5 characters before a change that is kept on record.
 * `children` hold what else the change needs (a person, a value); `canConfirm` says they are filled.
 */
export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  pending,
  error,
  canConfirm = true,
  destructive = false,
  testId,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel: string;
  onConfirm: (reason: string) => void;
  pending: boolean;
  error: string | null;
  canConfirm?: boolean;
  destructive?: boolean;
  testId: string;
  children?: ReactNode;
}) {
  const t = useTranslations('performanceCycles.reasonDialog');
  const common = useTranslations('performance.common');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (!open) setReason('');
  }, [open]);
  const valid = reason.trim().length >= 5;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={title}
        {...(description ? { description } : {})}
        footer={
          <>
            <DialogClose asChild>
              <Button>{common('cancel')}</Button>
            </DialogClose>
            <Button
              variant={destructive ? 'destructive' : 'primary'}
              loading={pending}
              disabled={!valid || !canConfirm}
              onClick={() => onConfirm(reason.trim())}
              data-testid={`${testId}-confirm`}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4" data-testid={testId}>
          {error && <Banner tone="negative" title={error} />}
          {children}
          <Field label={t('reason')} hint={t('reasonHint')} required>
            <Textarea
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              data-testid={`${testId}-reason`}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
