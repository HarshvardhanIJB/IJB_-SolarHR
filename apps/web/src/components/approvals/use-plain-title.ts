'use client';

import { formatDate } from '@solarhr/ui';
import { useCallback } from 'react';
import { plainTitle } from './kinds';

/** Titles as the person reads them: dates in words (see `plainTitle`). */
export function usePlainTitle() {
  return useCallback(
    (title: string) => plainTitle(title, (date) => formatDate(date, 'en-IN', 'short')),
    [],
  );
}
