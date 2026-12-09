import { and, eq } from '@solarhr/db/orm';
import { assetHandovers, assetHoldings } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { myPersonId, orgToday, trustedSession } from './context';
import { handoverViews, holdingViews, type HandoverView, type HoldingView } from './handover';
import { myReports, type ReportView } from './reports';

/* "My assets": ownership of the person record is the right to see these. */

export interface MyAssets {
  /** False when the login has no person record. */
  linked: boolean;
  today: string;
  held: HoldingView[];
  past: HoldingView[];
  handovers: HandoverView[];
  reports: ReportView[];
}

export async function myAssets(s: ScopedSession): Promise<MyAssets> {
  const today = await orgToday(s.tx, s.actor.orgId);
  const personId = await myPersonId(s);
  if (!personId) return { linked: false, today, held: [], past: [], handovers: [], reports: [] };
  const t = trustedSession(s);
  const items = await holdingViews(t, eq(assetHoldings.personId, personId));
  return {
    linked: true,
    today,
    held: items.filter((i) => i.outcome === 'held'),
    past: items.filter((i) => i.outcome !== 'held' && i.outcome !== 'cancelled'),
    handovers: await handoverViews(t, and(eq(assetHandovers.personId, personId))),
    reports: await myReports(s),
  };
}

/** Handovers the signed-in person still has to sign (for the home page). */
export async function myUnsignedHandovers(s: ScopedSession): Promise<HandoverView[]> {
  const personId = await myPersonId(s);
  if (!personId) return [];
  const t = trustedSession(s);
  const all = await handoverViews(
    t,
    and(eq(assetHandovers.personId, personId), eq(assetHandovers.status, 'issued')),
  );
  return all.filter((h) => h.signing === 'pending');
}
