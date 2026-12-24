import { businessDate, listInbox, searchRequests, type ScopedSession } from '@solarhr/core';
import { eq } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import { daysBetween } from './pure/dates';
import { registerReport, type Column, type Row } from './registry';

/*
 * Approvals belong to core, which registers no reports, so these two are registered here. Both rows
 * come from core's own reads: the viewer's inbox, and the requests `approvals.request.read` reaches.
 */

/** `leave.request` reads "Leave request". */
export const kindWords = (entityType: string): string => {
  const words = entityType.replace(/[._]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

async function zoneOf(s: ScopedSession): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return org?.timezone ?? 'Asia/Kolkata';
}

const columns: Column[] = [
  { key: 'request', header: 'Request', type: 'text' },
  { key: 'kind', header: 'Kind', type: 'text' },
  { key: 'sent', header: 'Sent on', type: 'date' },
  { key: 'days', header: 'Days waiting', type: 'integer' },
];

export function registerApprovalReports(): void {
  registerReport({
    id: 'approvals.waiting',
    title: 'Approvals waiting for you',
    note: 'Requests you can decide now, your delegations included. Days are calendar days since each was sent.',
    group: 'approvals',
    anyOf: ['reports.report.read'],
    filters: [],
    columns,
    rows: async ({ s, today }) => {
      const zone = await zoneOf(s);
      const items = await listInbox(s, { limit: 2000 });
      return items.map((item): Row => {
        const sent = businessDate(zone, item.submittedAt);
        return {
          request: item.title,
          kind: kindWords(item.entityType),
          sent,
          days: daysBetween(sent, today),
        };
      });
    },
  });

  registerReport({
    id: 'approvals.pending',
    title: 'All pending approvals',
    note: 'Every request still waiting for a decision that your role may read, oldest first.',
    group: 'approvals',
    anyOf: ['approvals.request.read'],
    wide: true,
    filters: [],
    columns,
    rows: async ({ s, today }) => {
      const zone = await zoneOf(s);
      const requests = await searchRequests(s, { status: 'pending', limit: 5000 });
      return requests
        .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime())
        .map((request): Row => {
          const sent = businessDate(zone, request.submittedAt);
          return {
            request: request.title,
            kind: kindWords(request.entityType),
            sent,
            days: daysBetween(sent, today),
          };
        });
    },
  });
}
