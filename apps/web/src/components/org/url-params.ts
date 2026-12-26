'use client';

import { useCallback, useEffect, useState } from 'react';

/** A value from the address, or nothing on the server and when the address does not carry it. */
export const readParam = (name: string): string | null =>
  typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get(name);

/** Whether a value from the address has the shape of a record id. */
export const isId = (value: string): boolean =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

/** Writes values into the address without a navigation; an empty value takes the key out. */
export function writeParams(values: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === '') url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  window.history.replaceState(null, '', url);
}

/**
 * One filter kept in the address (`?key=`), so back, reload and a shared link keep it. A value the
 * screen does not know (a hand-edited link) is ignored. Never for text that can name a person (a
 * search by name, phone or email): the address ends up in history and logs.
 */
export function useUrlParam<T extends string>(
  key: string,
  fallback: T,
  allowed?: readonly T[] | ((value: string) => boolean),
): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(fallback);
  // Read after mounting: the server renders the fallback. `allowed` is a constant of the screen.
  useEffect(() => {
    const wanted = readParam(key) as T | null;
    if (
      wanted !== null &&
      (!allowed || (typeof allowed === 'function' ? allowed(wanted) : allowed.includes(wanted)))
    )
      setValue(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const change = useCallback(
    (next: T) => {
      setValue(next);
      writeParams({ [key]: next === fallback ? null : next });
    },
    [key, fallback],
  );
  return [value, change];
}
