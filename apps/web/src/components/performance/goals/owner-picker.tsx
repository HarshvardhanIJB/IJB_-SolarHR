'use client';

import { Button, Field, Input, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';

export interface PickedOwner {
  personId: string;
  name: string;
}

/** Waits until typing pauses, so a search is not sent for every key. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Chooses whose goal this is, for a manager setting a goal for someone in their team. Two letters
 * or more are searched on the server; with nobody chosen the goal is the manager's own.
 */
export function OwnerPicker({
  value,
  onChange,
}: {
  value: PickedOwner | null;
  onChange: (owner: PickedOwner | null) => void;
}) {
  const t = useTranslations('performanceGoals.owner');
  const errorText = useErrorText();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 250);
  const ready = q.length >= 2;
  const search = trpc.performance.colleagues.search.useQuery(
    { q, limit: 8 },
    { enabled: ready && value === null, retry: false, refetchOnWindowFocus: false },
  );
  const found = search.data ?? [];

  return (
    <div data-testid="goal-owner">
      <Field
        label={t('label')}
        hint={value ? t('chosenHint') : t('hint')}
        optionalLabel={t('optional')}
      >
        {value ? (
          <div
            className="flex items-center justify-between gap-2 rounded-control border border-border bg-surface px-3 py-1.5"
            data-testid="owner-selected"
          >
            <span className="min-w-0 truncate text-body">{value.name}</span>
            <Button
              size="sm"
              onClick={() => {
                onChange(null);
                setText('');
              }}
            >
              {t('clear')}
            </Button>
          </div>
        ) : (
          <>
            <Input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={t('placeholder')}
              autoComplete="off"
              data-testid="owner-search"
            />
            {ready && search.isLoading && <Skeleton className="h-10" />}
            {ready && search.isError && (
              <p role="alert" className="text-callout text-negative-ink">
                {errorText(search.error)}
              </p>
            )}
            {ready && search.isSuccess && found.length === 0 && (
              <p className="text-callout text-text-2">{t('none')}</p>
            )}
            {found.length > 0 && (
              <ul
                className="flex flex-col rounded-control border border-border bg-surface p-1"
                data-testid="owner-results"
              >
                {found.map((person) => (
                  <li key={person.personId}>
                    <button
                      type="button"
                      data-testid="owner-option"
                      className="flex min-h-10 w-full flex-col items-start justify-center rounded-control px-3 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                      onClick={() => {
                        onChange({ personId: person.personId, name: person.name });
                        setText('');
                      }}
                    >
                      <span className="text-body">{person.name}</span>
                      {person.title && (
                        <span className="text-callout text-text-2">{person.title}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Field>
    </div>
  );
}
