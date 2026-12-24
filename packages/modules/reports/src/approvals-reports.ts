import {
  activeDelegationsTo,
  businessDate,
  listInbox,
  orgBusinessDate,
  searchRequests,
  type ScopedSession,
} from '@solarhr/core';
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

const age: Column[] = [
  { key: 'kind', header: 'Kind', type: 'text' },
  { key: 'sent', header: 'Sent on', type: 'date' },
  { key: 'days', header: 'Days waiting', type: 'integer' },
];
const titled: Column[] = [{ key: 'request', header: 'Request', type: 'text' }, ...age];

/** Every page of a list that comes in pages: nothing is left off the end of it. */
async function everyPage<T>(read: (offset: number, limit: number) => Promise<T[]>): Promise<T[]> {
  const size = 1000;
  const all: T[] = [];
  for (let offset = 0; ; offset += size) {
    const page = await read(offset, size);
    all.push(...page);
    if (page.length < size) return all;
  }
}

/** The delegations in force to the viewer: a file of their inbox is only theirs while these hold. */
async function delegationsKey(s: ScopedSession): Promise<string> {
  const me = s.actor.userId;
  if (!me) return '';
  const rows = await activeDelegationsTo(s, me, await orgBusinessDate(s, new Date()));
  return JSON.stringify(rows.map((d) => [d.delegatorId, d.entityTypes ?? null]).sort());
}

export function registerApprovalReports(): void {
  registerReport({
    id: 'approvals.waiting',
    title: 'Approvals waiting for you',
    note: 'Requests you can decide now, your delegations included, oldest first. Days are calendar days since each was sent.',
    group: 'approvals',
    anyOf: ['reports.report.read'],
    filters: [],
    columns: titled,
    rights: delegationsKey,
    rows: async ({ s, today }) => {
      const zone = await zoneOf(s);
      const items = await everyPage((offset, limit) => listInbox(s, { offset, limit }));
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
    note: 'How long each request still waiting for a decision has waited, oldest first. What a request says is shown to the people asked to decide it.',
    group: 'approvals',
    anyOf: ['approvals.request.read'],
    wide: true,
    filters: [],
    // No title: no screen lists these to a reader of all requests, and a title can name a pay hold,
    // a loan or a probation outcome.
    columns: age,
    rows: async ({ s, today }) => {
      const zone = await zoneOf(s);
      const requests = await everyPage((offset, limit) =>
        searchRequests(s, { status: 'pending', offset, limit }),
      );
      return requests
        .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime())
        .map((request): Row => {
          const sent = businessDate(zone, request.submittedAt);
          return {
            kind: kindWords(request.entityType),
            sent,
            days: daysBetween(sent, today),
          };
        });
    },
  });
}
