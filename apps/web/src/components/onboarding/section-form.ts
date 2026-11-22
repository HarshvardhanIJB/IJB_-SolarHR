'use client';

import { useEffect, useRef, useState } from 'react';
import { useFlow } from './flow';
import type { SectionView } from './hooks';

/**
 * The state of one section's form: filled from the server once, written back with `save`, and filled
 * again from the server after each save (so a new row has the id the server gave it and is not added twice).
 */
export function useSectionForm<T>(key: string, fromData: (data: unknown) => T, initial: T) {
  const flow = useFlow();
  const query = flow.useSection(key);
  const [value, setValue] = useState<T>(initial);
  const hydrated = useRef(false);
  const resync = useRef(false);
  const data = query.data as SectionView | undefined;
  useEffect(() => {
    if (!data) return;
    if (!hydrated.current || resync.current) {
      setValue(fromData(data.data));
      hydrated.current = true;
      resync.current = false;
    }
    // fromData is a pure function of the data
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const save = async (payload: unknown) => {
    resync.current = true;
    try {
      await flow.save(key, payload);
    } catch (error) {
      resync.current = false;
      throw error;
    }
  };
  const patch = (p: Partial<T>) => setValue((v) => ({ ...v, ...p }));
  return { value, setValue, patch, view: data, save, loading: query.isLoading };
}

export const str = (v: string | null | undefined): string => v ?? '';
export const orNull = (v: string): string | null => (v.trim() === '' ? null : v.trim());
