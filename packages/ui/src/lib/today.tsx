'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { toISO, type ISODate } from './dates';

const TodayContext = createContext<ISODate | null>(null);

/**
 * The organisation's date, given once by the app above its screens: every date and month picker
 * below opens on it and marks it, so no picker falls back to the browser's clock.
 */
export function PickerToday({ today, children }: { today: ISODate; children: ReactNode }) {
  return <TodayContext.Provider value={today}>{children}</TodayContext.Provider>;
}

/** A picker's today: its own prop, else the app's, else the browser's (showcase and tests). */
export function usePickerToday(own?: ISODate): ISODate {
  const given = useContext(TodayContext);
  return own ?? given ?? toISO(new Date());
}
