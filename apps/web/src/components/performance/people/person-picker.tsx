'use client';

import { Button, Input, Skeleton } from '@solarhr/ui';
import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';

export interface PickedPerson {
  personId: string;
  name: string;
  title: string | null;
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
 * Chooses one colleague by name: two letters or more are searched on the server (never yourself).
 * Once chosen, the person is shown with a way to change them (unless `locked`).
 */
export function PersonPicker({
  label,
  hint,
  value,
  onChange,
  locked = false,
  testId,
}: {
  label: string;
  hint?: string | undefined;
  value: PickedPerson | null;
  onChange: (person: PickedPerson | null) => void;
  locked?: boolean;
  testId: string;
}) {
  const t = useTranslations('performanceFeedback.picker');
  const errorText = useErrorText();
  const labelId = useId();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 250);
  const ready = q.length >= 2;
  const search = trpc.performance.colleagues.search.useQuery(
    { q, limit: 8 },
    { enabled: ready && value === null, retry: false, refetchOnWindowFocus: false },
  );

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid={testId}>
      <span id={labelId} className="text-callout font-medium text-text">
        {label}
      </span>
      {value ? (
        <div className="flex min-h-10 items-center justify-between gap-3 rounded-control border border-border bg-surface px-3 py-1.5">
          <span className="min-w-0">
            <span className="block truncate text-body" data-testid={`${testId}-chosen`}>
              {value.name}
            </span>
            <span className="block truncate text-callout text-text-2">
              {value.title ?? t('titleNone')}
            </span>
          </span>
          {!locked && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                onChange(null);
                setText('');
              }}
              data-testid={`${testId}-change`}
            >
              {t('change')}
            </Button>
          )}
        </div>
      ) : (
        <>
          <Input
            aria-labelledby={labelId}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('placeholder')}
            autoComplete="off"
            leading={<Search aria-hidden="true" />}
            data-testid={`${testId}-search`}
          />
          {!ready && <p className="text-callout text-text-2">{hint ?? t('hint')}</p>}
          {ready && (search.isLoading || q !== text.trim()) && (
            <div role="status" aria-label={t('searching')} className="flex flex-col gap-2">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          )}
          {ready && search.isError && (
            <p role="alert" className="text-callout text-negative-ink">
              {errorText(search.error)}
            </p>
          )}
          {ready && !search.isLoading && !search.isError && q === text.trim() && (
            <>
              {(search.data ?? []).length === 0 ? (
                <p className="text-callout text-text-2" data-testid={`${testId}-none`}>
                  {t('none')}
                </p>
              ) : (
                <ul
                  aria-label={t('results')}
                  className="flex flex-col overflow-hidden rounded-control border border-border bg-surface"
                >
                  {(search.data ?? []).map((p) => (
                    <li key={p.personId} className="border-b border-border last:border-0">
                      <button
                        type="button"
                        onClick={() => {
                          onChange({ personId: p.personId, name: p.name, title: p.title });
                          setText('');
                        }}
                        data-testid="person-option"
                        className="flex min-h-10 w-full flex-col items-start justify-center px-3 py-1.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
                      >
                        <span className="block max-w-full truncate text-body">{p.name}</span>
                        <span className="block max-w-full truncate text-callout text-text-2">
                          {p.title ?? t('titleNone')}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
