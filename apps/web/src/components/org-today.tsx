'use client';

import { createContext, useContext, type ReactNode } from 'react';

const OrgTodayContext = createContext<string | null>(null);

/** Hands the organisation's date, computed on the server, to every screen below it. */
export function OrgTodayProvider({ today, children }: { today: string; children: ReactNode }) {
  return <OrgTodayContext.Provider value={today}>{children}</OrgTodayContext.Provider>;
}

/** The organisation's date (YYYY-MM-DD). Available on the first render, server and browser alike. */
export function useOrgToday(): string {
  const today = useContext(OrgTodayContext);
  if (today === null) throw new Error('useOrgToday needs an OrgTodayProvider above it.');
  return today;
}
